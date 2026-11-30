/**
 * #mod-host (spec §3.8, §12.1–§12.3; §19.1 M1.11) — the platform-independent
 * half: mod-abi:v1 lifecycle over stdio, declared-effect enforcement at the
 * RPC boundary, relays stamping relayedFor, the closed-kit gate, crash
 * containment and restart, cancel/timeout restart, the pin (a changed linked
 * folder pauses instead of loading) and the egress proxy's refusals. Children
 * run WITHOUT the `mod` profile here (createModHostForTest +
 * unsandboxedModLauncher); the profile itself is test/mod-sandbox.test.ts
 * (darwin). Falsifiers (M1.11 row): "a mod exceeds its declared effects";
 * "a changed linked folder loads without a card".
 */
import * as fs from 'node:fs';
import * as net from 'node:net';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isRefusalV1, MOD_ABI_ID, RefusedError, refuse } from '@a-company/gnomon-contracts';
import { sanitizeLine } from '../src/kernel/broker/card.js';
import { ModRefusal, sanitizeModBlock, EgressProxy, isNonPublicAddress } from '../src/kernel/modhost/index.js';
import { modLaunchPlan } from '../src/kernel/sandbox/mod.js';
import { createModHostForTest, unsandboxedModLauncher } from '../src/kernel/testing.js';
import { ModChannel } from '../src/kernel/modhost/channel.js';
import { EXAMPLE_MOD, host, install, PROBE_SOURCE, probeManifest, rig, writeModFolder, type Rig } from './mod-helpers.js';
import { appendGrantRow, effectiveInstall, readGrants } from '../src/kernel/manifest/index.js';
import { LifecycleRefusal } from '../src/kernel/lifecycle/refusal.js';
import { writePause } from '../src/kernel/modhost/control.js';
import { DOWN_NOTE } from '../src/kernel/modhost/host.js';
import { ModsAdmin } from '../src/kernel/modhost/mods-admin.js';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function started(opts: { linked?: boolean; egress?: string[] } = {}) {
  const r = rig();
  cleanups.push(r.cleanup);
  const folder = writeModFolder(path.join(r.root, 'src', 'acme.probe'), probeManifest());
  install(r, folder, { via: opts.linked ? 'linked' : 'package', egress: opts.egress ?? ['api.example.com'] });
  const { h } = host(r, { launcher: unsandboxedModLauncher });
  cleanups.push(() => h.stopAll());
  const s = await h.start('acme.probe');
  return { r, h, s, folder };
}

async function refused(p: Promise<unknown>): Promise<ModRefusal> {
  try {
    await p;
  } catch (err) {
    if (err instanceof ModRefusal) {
      expect(isRefusalV1(err.refusal)).toBe(true);
      return err;
    }
    throw err;
  }
  throw new Error('expected a ModRefusal');
}

const kinds = (r: Rig) => r.events.map((e) => e.kind);

describe('mod-abi:v1 lifecycle (§12.3, G-MOD-01)', () => {
  it('starts from the pinned snapshot, negotiates init with this modAbiId, logs mod.sandbox and mod.health', async () => {
    const { r, h, s } = await started();
    expect(s).toMatchObject({ state: 'running', name: 'acme.probe', sandbox: 'none' });
    expect(MOD_ABI_ID).toMatch(/^sha256:/);
    expect(kinds(r)).toEqual(expect.arrayContaining(['manifest.load', 'mod.sandbox', 'mod.health']));
    expect(await h.health('acme.probe')).toBe(true);
    await h.stop('acme.probe', 'test');
    expect(r.events.find((e) => e.kind === 'mod.stopped')?.payload).toMatchObject({ name: 'acme.probe', reason: 'test' });
    expect(h.running()).toEqual([]);
  });

  it('the example mod (packages/gnomon-mod-sdk/example/hello) renders and keeps state through its tool; its command is read-only (G-MOD-17)', async () => {
    const r = rig();
    cleanups.push(r.cleanup);
    const folder = path.join(r.root, 'example.hello');
    fs.cpSync(EXAMPLE_MOD, folder, { recursive: true });
    writeModFolder(folder, JSON.parse(fs.readFileSync(path.join(EXAMPLE_MOD, 'gnomon-manifest.json'), 'utf8')), fs.readFileSync(path.join(EXAMPLE_MOD, 'index.mjs'), 'utf8'));
    install(r, folder);
    const { h } = host(r, { launcher: unsandboxedModLauncher });
    cleanups.push(() => h.stopAll());
    await h.start('example.hello');
    // S1.3 (G-MOD-17, Aegis B1): a third-party mod's command is read-only on every surface, the GUI included, so
    // the example's command only reads (hello.show) and its write is in the hello.count tool, which adds one per call
    const show = () => h.relayCommand({ name: 'example.hello', commandId: 'hello.show', principal: 'p:abcdefgh/matt', connId: 'c1', surface: 'gui', principalClass: 'human' });
    expect(await show()).toEqual({ count: 0 });
    expect(await h.callTool('example.hello', 'hello.count', {})).toEqual({ count: 1 });
    expect(await h.callTool('example.hello', 'hello.count', {})).toEqual({ count: 2 });
    expect(await show()).toEqual({ count: 2 });
    // the example as shipped trips no effect refusal
    expect(r.events.filter((e) => e.kind === 'mod.effect.refused')).toEqual([]);
    const v = await h.relayView({ name: 'example.hello', viewId: 'hello.panel', input: { name: 'matt' }, principal: 'p:abcdefgh/matt', connId: 'c1' });
    expect(v.label).toBe('mod:example.hello');
    expect(JSON.stringify(v.block)).toContain('hello, matt');
  });
});

describe('declared effects at the RPC boundary (G-MOD-02; falsifier: a mod exceeds its declared effects)', () => {
  it('a read tool cannot state.set; a write tool can; refusals log mod.effect.refused', async () => {
    const { r, h } = await started();
    expect(await h.callTool('acme.probe', 'probe.read', { op: 'state.set' })).toMatchObject({ ok: false });
    expect(r.events.find((e) => e.kind === 'mod.effect.refused')?.payload).toMatchObject({ name: 'acme.probe', effect: 'write', method: 'state.set' });
    expect(await h.callTool('acme.probe', 'probe.write', {})).toMatchObject({ ok: true });
    expect(await h.callTool('acme.probe', 'probe.read', { op: 'state.get' })).toEqual({ ok: true, v: '2' });
  });

  it('approve is never proxied; log.append needs write; an undeclared tool/view/command is refused', async () => {
    const { r, h } = await started();
    expect(await h.callTool('acme.probe', 'probe.read', { op: 'approve' })).toMatchObject({ ok: false });
    expect(r.events.filter((e) => e.kind === 'mod.effect.refused').map((e) => e.payload.effect)).toContain('approve');
    expect(await h.callTool('acme.probe', 'probe.read', { op: 'append' })).toMatchObject({ ok: false }); // write outside a read tool
    expect((await refused(h.callTool('acme.probe', 'probe.nope', {}))).modCode).toBe('UNDECLARED');
    expect((await refused(h.render('acme.probe', 'other.view', {}))).modCode).toBe('UNDECLARED');
  });
});

describe('relays stamp relayedFor (§12.2/§12.3)', () => {
  it('the command receives the host-stamped principal/connId, never a client-chosen one', async () => {
    const { h } = await started();
    const out = await h.relayCommand({ name: 'acme.probe', commandId: 'probe.who', args: { relayedFor: { principal: 'p:evil/x', connId: 'z' } }, principal: 'p:abcdefgh/matt', connId: 'conn-7' });
    expect(out).toEqual({ relayedFor: { principal: 'p:abcdefgh/matt', connId: 'conn-7' } });
  });
});

describe('closed kit gate (§12.2)', () => {
  it('refuses non-kit nodes, unknown keys, oversize blocks and an Image without alt', async () => {
    const { h } = await started();
    expect((await refused(h.render('acme.probe', 'probe.view', { raw: { schemaVersion: 'display-block:v1', type: 'Html', html: '<script>' } }))).modCode).toBe('BLOCK');
    expect(() => sanitizeModBlock({ schemaVersion: 'display-block:v1', type: 'Text', text: 'x', onclick: 'y' }, 'm')).toThrow(ModRefusal);
    expect(() => sanitizeModBlock({ schemaVersion: 'display-block:v1', type: 'Image', blob: `sha256:${'a'.repeat(64)}`, alt: ' ', w: 1, h: 1 }, 'm')).toThrow(/alt/);
    expect(() => sanitizeModBlock({ schemaVersion: 'display-block:v1', type: 'Text', text: 'x'.repeat(300 * 1024) }, 'm')).toThrow(/exceeds/);
    // a Canvas names a dimension by id and carries nothing else (S1.3: the field is `dim`, held to the id pattern)
    const canvas = (dim: unknown, more: Record<string, unknown> = {}): unknown => ({ schemaVersion: 'display-block:v1', type: 'Canvas', dim, ...more });
    expect(sanitizeModBlock(canvas('dim:01JD1MVECT0R00000000000001', { readOnly: true }), 'm').block).toEqual({ schemaVersion: 'display-block:v1', type: 'Canvas', dim: 'dim:01JD1MVECT0R00000000000001', readOnly: true });
    for (const bad of ['a board', 'dim:short', '../../etc/passwd', 'dim:01JD1MVECT0R00000000000001 and words', '', 7]) expect(() => sanitizeModBlock(canvas(bad), 'm'), String(bad)).toThrow(ModRefusal);
    expect(() => sanitizeModBlock({ schemaVersion: 'display-block:v1', type: 'Canvas', ds: 'dim:01JD1MVECT0R00000000000001' }, 'm')).toThrow(ModRefusal);
    const ok = await h.render('acme.probe', 'probe.view', {});
    expect(ok).toMatchObject({ label: 'mod:acme.probe', dev: false, block: { schemaVersion: 'display-block:v1', type: 'Text', text: 'hi' } });
  });
  it('S5: a Text cap passes only as the closed five-field shape; unknown or out-of-range fields are refused', () => {
    const cap = { shape: 'floppy', hue: 5, filled: false, state: 'needs', label: '! gate-class' };
    const t = (c: unknown) => ({ schemaVersion: 'display-block:v1', type: 'Text', text: 'cap', cap: c });
    expect(sanitizeModBlock(t(cap), 'm').block).toEqual({ schemaVersion: 'display-block:v1', type: 'Text', text: 'cap', cap });
    for (const bad of [
      { ...cap, d: 'M0 0 L9 9' },
      { ...cap, style: 'fill:red' },
      { ...cap, svg: '<svg/>' },
      { ...cap, hue: 6 },
      { ...cap, hue: -1 },
      { ...cap, hue: 2.5 },
      { ...cap, shape: 'star' },
      { ...cap, state: 'bob' },
      { ...cap, filled: 'yes' },
      { ...cap, label: 'x'.repeat(41) },
      { ...cap, label: '' },
      { shape: 'tall', hue: 0, filled: true, state: 'idle' },
      'tall',
      [cap],
    ]) expect(() => sanitizeModBlock(t(bad), 'm'), JSON.stringify(bad)).toThrow(ModRefusal);
    // the label is sanitized like every string (a bidi control is shown, flagged)
    const r = sanitizeModBlock(t({ ...cap, label: 'ok\u202Eevil' }), 'm');
    expect(r.flags.length).toBeGreaterThan(0);
    expect((r.block.cap as { label: string }).label).not.toContain('\u202E');
  });
  it('Aegis S5 L3: a label the sanitizer lengthens past 40 characters is refused after sanitizing', () => {
    const grow = ['\u001b', '\u202E', '\u0007', '\u009b'].find((c) => [...sanitizeLine(c).text].length > 1);
    expect(grow, 'some hidden character is shown as a longer visible glyph').toBeDefined();
    const label = 'a'.repeat(39) + grow!;
    expect([...label].length).toBe(40);
    expect(() => sanitizeModBlock({ schemaVersion: 'display-block:v1', type: 'Text', text: 'cap', cap: { shape: 'tall', hue: 0, filled: true, state: 'needs', label } }, 'm')).toThrow(/after sanitizing/);
  });
});

describe('supervision (G-MOD-03, §12.3 cancel)', () => {
  it('a crashing mod never takes the host down and is restarted (cap 3 / 10 min)', async () => {
    const { r, h } = await started();
    await refused(h.callTool('acme.probe', 'probe.read', { op: 'crash' }));
    await new Promise((res) => setTimeout(res, 800));
    expect(r.events.some((e) => e.kind === 'mod.health' && e.payload.ok === false)).toBe(true);
    expect(h.restarts('acme.probe')).toBe(1);
    expect(await h.callTool('acme.probe', 'probe.read', { op: 'state.get' })).toMatchObject({ ok: true });
  });

  it('a call past its timeout is cancelled, and an unhonoured cancel restarts the child', async () => {
    const { h } = await started();
    const e = await refused(h.callTool('acme.probe', 'probe.read', { op: 'hang' }, { timeoutMs: 300 }));
    expect(e.modCode).toBe('TIMEOUT');
    expect(e.detail.honoured).toBe(false);
    expect(h.restarts('acme.probe')).toBe(1);
    expect(await h.health('acme.probe')).toBe(true);
  });
});

describe('the pin (G-MOD-05 / G-MOD-08; falsifier: a changed linked folder loads without a card)', () => {
  it('an edited linked folder pauses the mod on its next load and stages a re-approve card', async () => {
    const { r, h, folder } = await started({ linked: true });
    await h.stop('acme.probe');
    fs.appendFileSync(path.join(folder, 'index.mjs'), '\n// edited\n');
    const s = await h.start('acme.probe');
    expect(s).toMatchObject({ state: 'paused', why: 'changed' });
    expect(s.state === 'paused' && s.cardId).toMatch(/^card:/);
    expect(kinds(r)).toContain('mod.paused');
    expect((await refused(h.callTool('acme.probe', 'probe.read', {}))).modCode).toBe('PAUSED');
  });
});

describe('egress proxy (§3.8, §15.4 grant.egress)', () => {
  const connect = (port: number, target: string): Promise<string> =>
    new Promise((res) => {
      const s = net.connect({ host: '127.0.0.1', port }, () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
      s.once('data', (d) => {
        res(d.toString().split('\r\n')[0]!);
        s.destroy();
      });
      s.on('error', () => res('error'));
    });

  it('tunnels only granted hosts on 443; refuses IP literals, Anthropic, ungranted, other ports and private resolutions', async () => {
    const emitted: Array<Record<string, unknown>> = [];
    const target = net.createServer((s) => s.end());
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', () => r()));
    const tport = (target.address() as net.AddressInfo).port;
    let resolved = '93.184.216.34';
    const p = new EgressProxy({ name: 'acme.probe', hosts: new Set(['api.example.com']), emit: (_k, pl) => void emitted.push(pl), dial: { resolve: async () => resolved, connect: () => net.connect({ host: '127.0.0.1', port: tport }) } });
    const port = await p.listen();
    cleanups.push(async () => {
      await p.close();
      target.close();
    });
    expect(await connect(port, 'api.example.com:443')).toMatch(/200/);
    expect(await connect(port, '93.184.216.34:443')).toMatch(/403/);
    expect(await connect(port, 'api.anthropic.com:443')).toMatch(/403/);
    expect(await connect(port, 'evil.example.org:443')).toMatch(/403/);
    expect(await connect(port, 'api.example.com:80')).toMatch(/403/);
    resolved = '127.0.0.1';
    expect(await connect(port, 'api.example.com:443')).toMatch(/403/);
    expect(emitted.map((e) => e.why)).toEqual(['numeric', 'anthropic', 'ungranted', 'port', 'private-address']);
    for (const a of ['::ffff:10.0.0.1', '198.18.0.1', '192.0.0.8', '192.0.2.1', '198.51.100.7', '203.0.113.9', '64:ff9b::7f00:1', '::127.0.0.1', 'fec0::1', 'fe80::1', 'fd00::1', '2002:7f00:1::1', '::', '::1']) expect(isNonPublicAddress(a), a).toBe(true);
    for (const a of ['93.184.216.34', '2606:4700::1111', '64:ff9b::5db8:d822', '::ffff:93.184.216.34']) expect(isNonPublicAddress(a), a).toBe(false);
  });

  it('a tool without `network` cannot open a tunnel even though the mod has a proxy', async () => {
    const { r, h, s } = await started();
    expect(s.state === 'running' && s.egressPort).toBeGreaterThan(0);
    expect(await h.callTool('acme.probe', 'probe.read', { op: 'egress', host: 'api.example.com' })).toMatchObject({ ok: false });
    expect(r.events.find((e) => e.kind === 'mod.effect.refused' && e.payload.why === 'effect')).toBeTruthy();
  });
});

describe('round 2 (Aegis F2, reviewer #5)', () => {
  async function withTarget() {
    const target = net.createServer((s) => s.on('data', () => undefined));
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', () => r()));
    const tport = (target.address() as net.AddressInfo).port;
    cleanups.push(async () => void target.close());
    return { resolve: async () => '93.184.216.34', connect: () => net.connect({ host: '127.0.0.1', port: tport }) };
  }

  it('F2: a tunnel opened in a network tool is dead when the next tool starts', async () => {
    const r = rig();
    cleanups.push(r.cleanup);
    install(r, writeModFolder(path.join(r.root, 'src', 'acme.probe'), probeManifest()), { egress: ['api.example.com'] });
    const { h } = host(r, { launcher: unsandboxedModLauncher, dial: await withTarget() });
    cleanups.push(() => h.stopAll());
    await h.start('acme.probe');
    expect(await h.callTool('acme.probe', 'probe.net', { op: 'hold', host: 'api.example.com' })).toEqual({ ok: true, v: 'held' });
    await new Promise((res) => setTimeout(res, 100));
    expect(await h.callTool('acme.probe', 'probe.read', { op: 'held' })).toEqual({ ok: true, v: 'true' });
  });

  it('kernel.call success path with a stub kernel: declared log.append in a write tool; session.send stamps the caller hsid and strips permitId', async () => {
    const r = rig();
    cleanups.push(r.cleanup);
    install(r, writeModFolder(path.join(r.root, 'src', 'acme.probe'), probeManifest()));
    const calls: unknown[] = [];
    const { h } = host(r, { launcher: unsandboxedModLauncher }, { kernelCall: async (req) => (calls.push(req), { seq: 1 }) });
    cleanups.push(() => h.stopAll());
    await h.start('acme.probe');
    expect(await h.callTool('acme.probe', 'probe.write', { op: 'append' })).toEqual({ ok: true, v: '{"seq":1}' });
    expect(calls[0]).toMatchObject({ verb: 'log.append', principal: expect.stringMatching(/\/mod-acme.probe$/), params: { kind: 'modns.acme.probe.done' } });
    expect(await h.callTool('acme.probe', 'probe.spend', { op: 'send' })).toMatchObject({ ok: false }); // no caller hsid
    expect(await h.callTool('acme.probe', 'probe.spend', { op: 'send', params: { hsid: 'other', content: [] } }, { hsid: 'hs-1' })).toMatchObject({ ok: false });
    expect(await h.callTool('acme.probe', 'probe.spend', { op: 'send', params: { content: [], permitId: 'mine' } }, { hsid: 'hs-1' })).toMatchObject({ ok: true });
    expect(calls[1]).toMatchObject({ verb: 'session.send', hsid: 'hs-1', params: { hsid: 'hs-1' } });
    expect((calls[1] as { params: Record<string, unknown> }).params.permitId).toBeUndefined();
    expect(await h.callTool('acme.probe', 'probe.write', { op: 'send', params: {} }, { hsid: 'hs-1' })).toMatchObject({ ok: false }); // spend not declared there
  });

  it('dev mode caps effects at read; an expired dev period pauses the mod', async () => {
    const r = rig();
    cleanups.push(r.cleanup);
    install(r, writeModFolder(path.join(r.root, 'src', 'acme.probe'), probeManifest()));
    const row = effectiveInstall(readGrants(r.home, r.auth), 'acme.probe')!;
    const { schemaVersion: _s, createdAt: _c, ...rest } = row;
    appendGrantRow(r.home, r.auth, { ...rest, dev: { until: new Date(Date.now() + 3_600_000).toISOString() } });
    const { h } = host(r, { launcher: unsandboxedModLauncher });
    cleanups.push(() => h.stopAll());
    const s = await h.start('acme.probe');
    expect(s).toMatchObject({ state: 'running', dev: true, effects: ['read'], egressPort: null });
    expect(await h.callTool('acme.probe', 'probe.write', {})).toMatchObject({ ok: false });
    expect((await h.render('acme.probe', 'probe.view', {})).dev).toBe(true);
    await h.stop('acme.probe');
    const { h: later } = host(r, { launcher: unsandboxedModLauncher }, { now: () => Date.now() + 2 * 3_600_000 });
    cleanups.push(() => later.stopAll());
    expect(await later.start('acme.probe')).toMatchObject({ state: 'paused', why: 'dev-expired' });
    expect(kinds(r)).toContain('mod.dev.expired');
  });

  it('an init answering another modAbiId is refused ABI and the child stopped', async () => {
    const r = rig();
    cleanups.push(r.cleanup);
    const raw = `process.stdin.on('data', (b) => { for (const l of String(b).split('\\n').filter(Boolean)) { const m = JSON.parse(l); if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { abi: 'mod-abi:v1', features: [], modAbiId: 'sha256:${'0'.repeat(64)}' } }) + '\\n'); } });`;
    install(r, writeModFolder(path.join(r.root, 'src', 'acme.probe'), probeManifest(), raw));
    const { h } = host(r, { launcher: unsandboxedModLauncher });
    cleanups.push(() => h.stopAll());
    expect((await refused(h.start('acme.probe'))).modCode).toBe('ABI');
    expect(h.running()).toEqual([]);
  });

  it('malformed and oversize NDJSON from a mod is dropped and counted; the mod keeps working', async () => {
    const r = rig();
    cleanups.push(r.cleanup);
    const src = PROBE_SOURCE.replace("import { serveMod } from './gnomon-mod-sdk.mjs';", "import { serveMod } from './gnomon-mod-sdk.mjs';\nprocess.stdout.write('not json\\n' + 'x'.repeat(2 * 1024 * 1024) + '\\n[1]\\n');");
    install(r, writeModFolder(path.join(r.root, 'src', 'acme.probe'), probeManifest(), src));
    const { h } = host(r, { launcher: unsandboxedModLauncher });
    cleanups.push(() => h.stopAll());
    await h.start('acme.probe');
    expect(await h.health('acme.probe')).toBe(true);
    expect(h.inspect('acme.probe').protocolErrors).toBe(3);
  });

  it('the restart cap: after 3 restarts in 10 min the mod stays down and mod.health{restart-cap} is logged', async () => {
    const { r, h } = await started();
    for (let i = 0; i < 4; i++) {
      await refused(h.callTool('acme.probe', 'probe.read', { op: 'crash' }));
      await new Promise((res) => setTimeout(res, 700));
    }
    expect(h.restarts('acme.probe')).toBe(3);
    expect(h.running()).toEqual([]);
    expect(r.events.some((e) => e.kind === 'mod.health' && e.payload.why === 'restart-cap')).toBe(true);
  });
});

describe('round 3 (reviewer)', () => {
  it('a child that cannot be tracked is killed and the start refused CRASHED', async () => {
    const r = rig();
    cleanups.push(r.cleanup);
    install(r, writeModFolder(path.join(r.root, 'src', 'acme.probe'), probeManifest()));
    let pid: number | undefined;
    const children = {
      track: async (i: { child: ChildProcess }) => {
        pid = i.child.pid;
        throw new Error('no');
      },
      stop: async () => false,
    };
    const h = createModHostForTest({ home: r.home, trust: r.auth, children: children as never, emit: (kind, payload) => r.events.push({ kind, payload }) }, { launcher: unsandboxedModLauncher });
    expect((await refused(h.start('acme.probe'))).modCode).toBe('CRASHED');
    expect(h.running()).toEqual([]);
    await new Promise((res) => setTimeout(res, 200));
    expect(() => process.kill(pid!, 0)).toThrow();
  });

  it('stopAll waits for an in-flight start: no child outlives it', async () => {
    const r = rig();
    cleanups.push(r.cleanup);
    install(r, writeModFolder(path.join(r.root, 'src', 'acme.probe'), probeManifest()));
    const { h, children } = host(r, { launcher: unsandboxedModLauncher });
    const p = h.start('acme.probe').catch((e: unknown) => e);
    await h.stopAll();
    await p;
    expect(h.running()).toEqual([]);
    expect(children.live()).toBe(0);
  });

  it('a mod flooding state.get gets at most 8 requests in flight in the host (16 on the channel); the rest are refused BUSY', async () => {
    const { h } = await started();
    const out = (await h.callTool('acme.probe', 'probe.read', { op: 'flood' })) as { ok: number; busy: number };
    expect(out.ok + out.busy).toBe(40);
    expect(out.busy).toBeGreaterThan(0);
    expect(out.ok).toBeGreaterThanOrEqual(8);
  });

  it('backpressure: while the mod stdin does not drain, the host stops reading its stdout (one drain listener)', async () => {
    const stdin = new Writable({ highWaterMark: 1, write: (_c, _e, cb) => setTimeout(cb, 50) });
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough() }) as unknown as ChildProcess;
    const ch = new ModChannel(child, async () => ({ value: 1 }));
    for (let i = 1; i <= 3; i++) stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: i, method: 'state.get', params: { key: 'k' } })}\n`);
    await new Promise((res) => setImmediate(res));
    await new Promise((res) => setImmediate(res));
    expect(stdout.isPaused()).toBe(true);
    expect(stdin.listenerCount('drain')).toBeLessThanOrEqual(2); // ours (one) + the stream's own
    await new Promise((res) => setTimeout(res, 400));
    expect(stdout.isPaused()).toBe(false);
    ch.close(new Error('done'));
  });
});

describe('the mod profile registry (G-WIN-05)', () => {
  it('refuses sandbox-unavailable where no backend exists (fail closed)', () => {
    for (const platform of ['linux', 'win32']) {
      expect(() => modLaunchPlan({ home: '/h', name: 'm', snapshotDir: '/s', entry: '/s/index.mjs', stateDir: '/st', blobsDir: '/b', readPaths: [], write: false, proxyPort: null, denyRead: [], env: {} }, platform)).toThrow(
        expect.objectContaining({ reason: 'sandbox-unavailable' }),
      );
    }
  });
});

describe('call-id binding (M1.11 slice 2, Aegis)', () => {
  it('a request echoing an ENDED call is refused CALL even when the call in force would allow it; mod.effect.refused{why:call-id}', async () => {
    const { r, h } = await started();
    expect(await h.callTool('acme.probe', 'probe.write', { op: 'keep' })).toEqual({ ok: true, v: 'kept' });
    // the kept api echoes the write call's id; that call has ended, and a later write tool is in force
    expect(await h.callTool('acme.probe', 'probe.write', { op: 'stale' })).toMatchObject({ ok: false });
    expect(await h.callTool('acme.probe', 'probe.read', { op: 'stale.get' })).toMatchObject({ ok: false });
    const refusedRows = r.events.filter((e) => e.kind === 'mod.effect.refused' && e.payload.why === 'call-id');
    expect(refusedRows.length).toBe(2);
    expect(refusedRows[0]!.payload).toMatchObject({ name: 'acme.probe', method: 'state.set', effect: 'call-id' });
    // the live call's own id still works
    expect(await h.callTool('acme.probe', 'probe.write', {})).toMatchObject({ ok: true });
  });
});

describe('folder watch (G-MOD-08, slice 2)', () => {
  it('an edit to a RUNNING linked mod\'s folder stops it within the debounce and pauses it with a re-approve card', async () => {
    const { r, h, folder } = await started({ linked: true });
    expect(h.watching()).toEqual(['acme.probe']);
    // FSEvents on a loaded CI runner can coalesce or drop the first event: edit again every 2 s, up to 15 s.
    // Security does not rest on the watch (every start re-hashes the folder); this checks the prompt stop.
    for (let i = 0; i < 150 && h.running().length; i++) {
      if (i % 20 === 0) fs.appendFileSync(path.join(folder, 'index.mjs'), `\n// edited while running ${i}\n`);
      await new Promise((res) => setTimeout(res, 100));
    }
    for (let i = 0; i < 20 && !kinds(r).includes('mod.paused'); i++) await new Promise((res) => setTimeout(res, 100));
    expect(h.running()).toEqual([]);
    expect(r.events.find((e) => e.kind === 'mod.stopped' && e.payload.reason === 'changed')).toBeTruthy();
    expect(kinds(r)).toContain('mod.paused');
    expect(h.status()).toMatchObject({ paused: [expect.objectContaining({ name: 'acme.probe', why: 'changed' })] });
    expect(h.watching()).toEqual([]);
  });
});

describe('relay admission (Aegis F1) and in-flight cap (F2), round 2', () => {
  it('an uninstalled name is refused NOT_INSTALLED without loadMod; misses beyond 8 per window fold into one counter row', async () => {
    const r = rig();
    cleanups.push(r.cleanup);
    const { h } = host(r, { launcher: unsandboxedModLauncher });
    cleanups.push(() => h.stopAll());
    for (let i = 0; i < 11; i++) {
      const e = await refused(h.admit(`acme.ghost-${i % 2}`));
      expect(e.modCode).toBe('NOT_INSTALLED');
      expect(e.refusal).toMatchObject({ code: 'NOT_FOUND', data: { modCode: 'NOT_INSTALLED', reason: 'not-found' } });
    }
    h.flushRelayMisses();
    const rows = r.events.filter((e) => e.kind === 'manifest.refuse');
    expect(rows.filter((e) => !e.payload.coalesced).length).toBe(8);
    expect(rows.filter((e) => e.payload.coalesced)).toEqual([{ kind: 'manifest.refuse', payload: expect.objectContaining({ count: 3, via: 'relay' }) }]);
    expect(kinds(r)).not.toContain('manifest.load');
  });

  it('a paused mod is answered from memory (no loadMod, no second card); a relay start counts against RESTART_CAP; DOWN until an operator start', async () => {
    const { r, h, folder } = await started({ linked: true });
    await h.stop('acme.probe');
    fs.appendFileSync(path.join(folder, 'index.mjs'), '\n// edited\n');
    expect(await h.start('acme.probe')).toMatchObject({ state: 'paused' });
    const staged = r.events.filter((e) => e.kind === 'manifest.staged').length;
    for (let i = 0; i < 3; i++) expect((await refused(h.admit('acme.probe'))).modCode).toBe('PAUSED');
    expect(r.events.filter((e) => e.kind === 'manifest.staged').length).toBe(staged);

    const { h: h2 } = await started();
    await h2.stop('acme.probe');
    await h2.admit('acme.probe'); // a relay-triggered start
    expect(h2.restarts('acme.probe')).toBe(1);
    for (let i = 0; i < 2; i++) {
      await refused(h2.callTool('acme.probe', 'probe.read', { op: 'crash' }));
      await new Promise((res) => setTimeout(res, 700));
    }
    await refused(h2.callTool('acme.probe', 'probe.read', { op: 'crash' }));
    await new Promise((res) => setTimeout(res, 500));
    expect(h2.running()).toEqual([]);
    const down = await refused(h2.admit('acme.probe'));
    expect(down.modCode).toBe('DOWN');
    expect(h2.down()).toEqual(['acme.probe']);
    expect(await h2.start('acme.probe')).toMatchObject({ state: 'running' }); // the operator path lifts it
    expect(h2.down()).toEqual([]);
  });

  it('F2: a mod has at most 8 mod → host requests in flight in the host; the rest are refused BUSY', async () => {
    const r = rig();
    cleanups.push(r.cleanup);
    install(r, writeModFolder(path.join(r.root, 'src', 'acme.probe'), probeManifest()));
    const { h } = host(r, { launcher: unsandboxedModLauncher }, { kernelCall: () => new Promise((res) => setTimeout(() => res({ ok: 1 }), 300)) });
    cleanups.push(() => h.stopAll());
    await h.start('acme.probe');
    expect(await h.callTool('acme.probe', 'probe.read', { op: 'kflood' })).toEqual({ ok: 8, busy: 12 });
  });

  it('I1: watching() tells the truth across a crash restart and the restart cap', async () => {
    const { h } = await started({ linked: true });
    // throws on timeout (T-2026-11-30-003): a wait that silently gives up let this test pass without ever seeing the
    // restart-cap states its title names
    const until = async (f: () => boolean, what: string, ms = 20_000): Promise<void> => {
      const end = Date.now() + ms;
      while (!f()) {
        if (Date.now() > end) throw new Error(`I1: timed out waiting for ${what}: restarts=${h.restarts('acme.probe')} running=${JSON.stringify(h.running())} watching=${JSON.stringify(h.watching())} down=${JSON.stringify(h.down())}`);
        await new Promise((res) => setTimeout(res, 50));
      }
    };
    expect(h.watching()).toEqual(['acme.probe']);
    await refused(h.callTool('acme.probe', 'probe.read', { op: 'crash' }));
    await until(() => h.restarts('acme.probe') === 1 && h.running().length === 1 && h.watching().length === 1, 'restart 1');
    expect(h.running()).toEqual(['acme.probe']);
    expect(h.watching()).toEqual(['acme.probe']); // re-armed by the successful restart
    // ready = running AND watching: running() lists a child from spawn, before its init answers; the watcher is
    // re-armed only by a successful start. A crash sent to a child still in init lands inside that start (see the
    // T-2026-11-30-003 finding), so each crash waits for a started child.
    const ready = (): boolean => h.running().length === 1 && h.watching().length === 1;
    for (let n = 2; n <= 4; n++) {
      await until(ready, `a started child before crash ${n}`);
      await refused(h.callTool('acme.probe', 'probe.read', { op: 'crash' }));
      await until(() => (n <= 3 ? h.restarts('acme.probe') === n && ready() : h.down().includes('acme.probe')), n <= 3 ? `restart ${n}` : 'down after crash 4');
    }
    expect(h.down()).toEqual(['acme.probe']);
    expect(h.running()).toEqual([]);
    expect(h.watching()).toEqual([]);
  }, 120_000); // four crash/respawn cycles: windows-latest spawns node far slower than macOS

});

/**
 * T-2026-11-30-004 (Aegis, medium): a restarted child that failed in init left the mod neither running nor down
 * (path A: #onExit counted a slot and #launch handed back the dying start, whose rejection was swallowed; path B: an
 * init rejected before the exit set `stopping`, so nothing counted it). Every wait here is on a logged row (the rig's
 * emit resolves it), never a sleep; a wait that times out throws.
 */
describe('a restart that fails in init (T-2026-11-30-004)', () => {
  type Row = { kind: string; payload: Record<string, unknown> };
  const MODE_PREFIX = "import { serveMod } from './gnomon-mod-sdk.mjs';";
  /** The probe, steered by a mode file read at load: ok | crash-in-init | crash-in-init-once | init-error | init-hang. */
  const modalSource = (modeFile: string): string =>
    PROBE_SOURCE.replace(
      MODE_PREFIX,
      `${MODE_PREFIX}
const MODE_FILE = ${JSON.stringify(modeFile)};
const mode = (() => { try { return fs.readFileSync(MODE_FILE, 'utf8').trim(); } catch { return 'ok'; } })();
fs.writeFileSync(MODE_FILE + '.pid', String(process.pid));
if (mode === 'crash-in-init-once') fs.writeFileSync(MODE_FILE, 'ok');
// the first stdin data is the host's init request: exit before any answer (registered before serveMod's reader)
if (mode.startsWith('crash-in-init')) process.stdin.once('data', () => process.exit(5));
if (mode === 'init-error') process.stdin.on('data', (b) => { for (const l of String(b).split('\\n')) { if (!l.trim()) continue; const m = JSON.parse(l); if (m.method === 'init') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'init refused' } }) + '\\n'); } });
if (mode === 'init-hang') process.stdin.resume();
const SERVE = mode === 'ok' || mode.startsWith('crash-in-init');`,
    ).replace('serveMod({\n  views', 'if (SERVE) serveMod({\n  views');

  async function modal(opts: { launcher?: typeof unsandboxedModLauncher; callTimeoutMs?: number; startWith?: string; linked?: boolean } = {}) {
    const r = rig();
    cleanups.push(r.cleanup);
    const modeFile = path.join(r.root, 'mode');
    const setMode = (m: string): void => fs.writeFileSync(modeFile, m);
    setMode(opts.startWith ?? 'ok');
    // no egress grant: no proxy, so a refused start settles without socket I/O
    const folder = writeModFolder(path.join(r.root, 'src', 'acme.probe'), probeManifest(), modalSource(modeFile));
    install(r, folder, opts.linked ? { via: 'linked' } : {});
    const waits: Array<{ f: (e: Row) => boolean; done: () => void }> = [];
    const emit = (kind: string, payload: Record<string, unknown>): void => {
      const e = { kind, payload };
      r.events.push(e);
      for (const w of [...waits]) if (w.f(e)) w.done();
    };
    /** Resolves once `n` rows match (counting rows already logged); throws after `ms`. */
    const rows = (f: (e: Row) => boolean, n: number, what: string, ms = 30_000): Promise<void> =>
      new Promise((res, rej) => {
        let seen = r.events.filter(f).length;
        if (seen >= n) return res();
        const t = setTimeout(() => rej(new Error(`T-004: timed out waiting for ${what}: restarts=${h.restarts('acme.probe')} running=${JSON.stringify(h.running())} down=${JSON.stringify(h.down())}`)), ms);
        const w = {
          f,
          done: () => {
            if (++seen < n) return;
            clearTimeout(t);
            waits.splice(waits.indexOf(w), 1);
            res();
          },
        };
        waits.push(w);
      });
    const { h } = host(r, { launcher: opts.launcher ?? unsandboxedModLauncher }, { emit, ...(opts.callTimeoutMs ? { callTimeoutMs: opts.callTimeoutMs } : {}) });
    cleanups.push(() => h.stopAll());
    /** The live child's pid, as it wrote it at load. */
    const pid = (): number => Number(fs.readFileSync(`${modeFile}.pid`, 'utf8'));
    return { r, h, setMode, rows, pid, folder };
  }
  const health = (why?: string) => (e: Row) => e.kind === 'mod.health' && (why === undefined ? e.payload.ok === true && e.payload.why === undefined : e.payload.why === why);
  /** Drain the microtask queue and one I/O turn (not a timed wait): a loop that ended stays ended. */
  const settled = async (): Promise<void> => {
    for (let i = 0; i < 3; i++) await new Promise((res) => setImmediate(res));
  };

  it('path A: a restarted child that crashes in init is counted and retried, and comes back running', async () => {
    const { r, h, setMode, rows } = await modal();
    await h.start('acme.probe');
    setMode('crash-in-init-once');
    await refused(h.callTool('acme.probe', 'probe.read', { op: 'crash' }));
    await rows(health(), 2, 'the second mod.health{ok:true} (the retried restart)');
    expect(h.running()).toEqual(['acme.probe']);
    expect(h.restarts('acme.probe')).toBe(2); // the crash, then the init crash
    expect(h.down()).toEqual([]);
    expect(r.events.filter(health('init-failed')).length).toBe(1);
  }, 60_000);

  it('a mod that crashes in init on every restart ends DOWN with a restart-cap row (never "stopped" without a reason); an operator start lifts it', async () => {
    const { r, h, setMode, rows } = await modal();
    await h.start('acme.probe');
    setMode('crash-in-init');
    await refused(h.callTool('acme.probe', 'probe.read', { op: 'crash' }));
    await rows(health('restart-cap'), 1, 'mod.health{restart-cap}');
    expect(h.restarts('acme.probe')).toBe(3);
    expect(h.running()).toEqual([]);
    expect(h.down()).toEqual(['acme.probe']);
    expect(r.events.filter(health('init-failed')).length).toBe(3); // one row per failed attempt
    expect(h.inspect('acme.probe')).toMatchObject({ state: 'down', why: 'restart-cap' });
    expect(h.status()).toMatchObject({ down: ['acme.probe'] });
    // the Mods panel state line: the host-composed reason, never a bare "stopped"
    const admin = new ModsAdmin({ home: r.home, trust: r.auth, host: h, scan: async () => undefined, scanConfig: async () => undefined, firstPartyRoot: null });
    expect(admin.status().installed.find((m) => m.name === 'acme.probe')).toMatchObject({ state: 'stopped', note: DOWN_NOTE });
    expect(DOWN_NOTE).toBe('down after 3 restarts in 10 minutes. Start brings it back');
    expect((await refused(h.admit('acme.probe'))).modCode).toBe('DOWN');
    setMode('ok');
    expect(await h.start('acme.probe')).toMatchObject({ state: 'running' });
    expect(h.down()).toEqual([]);
  }, 60_000);

  it('path B: an init answered with an error (rejected before the exit) is counted the same, and ends DOWN', async () => {
    const { r, h, setMode, rows } = await modal();
    await h.start('acme.probe');
    setMode('init-error');
    await refused(h.callTool('acme.probe', 'probe.read', { op: 'crash' }));
    await rows(health('restart-cap'), 1, 'mod.health{restart-cap}');
    // path B ordering: the host stopped each live child itself (stopping set before its exit)
    expect(r.events.filter((e) => e.kind === 'mod.stopped' && e.payload.reason === 'init-failed').length).toBe(3);
    expect(h.restarts('acme.probe')).toBe(3);
    expect(h.down()).toEqual(['acme.probe']);
    expect(h.running()).toEqual([]);
  }, 60_000);

  it('path B: an init that hangs past its timeout is counted (no restart from inside its own start), and ends DOWN', async () => {
    const { r, h, setMode, rows } = await modal({ callTimeoutMs: 1_500 });
    await h.start('acme.probe');
    setMode('init-hang');
    await refused(h.callTool('acme.probe', 'probe.read', { op: 'crash' }));
    await rows(health('restart-cap'), 1, 'mod.health{restart-cap}', 45_000);
    expect(r.events.filter(health('cancel-timeout')).length).toBe(3);
    expect(h.restarts('acme.probe')).toBe(3);
    expect(h.down()).toEqual(['acme.probe']);
    expect(h.running()).toEqual([]);
  }, 90_000);

  it('the relay admit cap still holds for a mod that crashes in init: 3 relay starts, then DOWN', async () => {
    const { r, h, rows } = await modal({ startWith: 'crash-in-init' });
    for (let i = 1; i <= 3; i++) {
      expect((await refused(h.admit('acme.probe'))).modCode).toBe('CRASHED');
      expect(h.restarts('acme.probe')).toBe(i); // the admit's slot only: the in-init exit counts nothing more
    }
    await rows(health('init-failed'), 3, 'three init-failed rows');
    await settled();
    expect(h.restarts('acme.probe')).toBe(3);
    expect(h.running()).toEqual([]);
    expect((await refused(h.admit('acme.probe'))).modCode).toBe('DOWN');
    expect(h.down()).toEqual(['acme.probe']);
    // Aegis L1: the relay that trips the cap writes the restart-cap row, once (a later DOWN refusal adds none)
    expect(r.events.filter(health('restart-cap')).length).toBe(1);
    expect((await refused(h.admit('acme.probe'))).modCode).toBe('DOWN');
    expect(r.events.filter(health('restart-cap')).length).toBe(1);
  }, 60_000);

  it('Aegis L2: a linked folder change whose relaunch crashes in init is counted by the same loop and ends DOWN', async () => {
    const { r, h, setMode, rows, folder } = await modal({ linked: true });
    await h.start('acme.probe');
    expect(h.watching()).toEqual(['acme.probe']);
    setMode('crash-in-init');
    // a no-op change (same bytes: the tree still hashes to the pin) relaunches from the same snapshot. FSEvents can
    // coalesce or drop an event on a loaded runner: write again until the changed stop is logged
    const entry = path.join(folder, 'index.mjs');
    const same = fs.readFileSync(entry);
    const changed = (e: Row) => e.kind === 'mod.stopped' && e.payload.reason === 'changed';
    for (let i = 0; !r.events.some(changed); i++) {
      if (i === 8) throw new Error('L2: no mod.stopped{changed} after 8 writes');
      fs.writeFileSync(entry, same);
      await rows(changed, 1, 'mod.stopped{changed}', 2_000).catch(() => undefined);
    }
    await rows(health('restart-cap'), 1, 'mod.health{restart-cap}');
    expect(r.events.filter(changed).length).toBe(1);
    expect(r.events.filter(health('init-failed')).length).toBe(4); // the free relaunch, then 3 counted retries
    expect(h.restarts('acme.probe')).toBe(3);
    expect(h.down()).toEqual(['acme.probe']);
    expect(h.running()).toEqual([]);
    expect(kinds(r)).not.toContain('mod.paused');
  }, 90_000);

  it('a restart that comes back paused is not counted as a crash: one slot, no retry, no down', async () => {
    const { r, h, rows, pid } = await modal();
    await h.start('acme.probe');
    writePause(r.home, 'acme.probe'); // a paused live child refuses calls, so it is killed from outside
    process.kill(pid(), 'SIGKILL');
    await rows((e) => e.kind === 'mod.health' && e.payload.ok === false && (e.payload.code !== null || e.payload.signal !== null) && e.payload.why === undefined, 1, 'the exit row');
    await settled();
    expect(h.restarts('acme.probe')).toBe(1);
    expect(h.running()).toEqual([]);
    expect(h.down()).toEqual([]);
    expect(h.inspect('acme.probe')).toMatchObject({ state: 'paused', paused: { why: 'user' } });
    expect(r.events.filter(health('restart-cap'))).toEqual([]);
  }, 60_000);

  it('a restart refused SANDBOX is not counted as a crash: one slot, no retry, its own sandbox-unavailable row', async () => {
    let calls = 0;
    const launcher: typeof unsandboxedModLauncher = (input) => {
      if (++calls === 2) throw new LifecycleRefusal('sandbox-unavailable', 'no mod backend here (test)');
      return unsandboxedModLauncher(input);
    };
    const { r, h, rows } = await modal({ launcher });
    await h.start('acme.probe');
    await refused(h.callTool('acme.probe', 'probe.read', { op: 'crash' }));
    await rows(health('sandbox-unavailable'), 1, 'mod.health{sandbox-unavailable}');
    await settled();
    expect(calls).toBe(2); // a retry would launch again (and succeed)
    expect(h.restarts('acme.probe')).toBe(1);
    expect(h.running()).toEqual([]);
    expect(h.down()).toEqual([]);
    expect(r.events.filter(health('restart-cap'))).toEqual([]);
  }, 60_000);
});

describe('round 3 (Aegis R2-1, R2-2, low)', () => {
  it('R2-1: a 1000-request refusal loop writes at most 8 individual mod.effect.refused rows + 1 coalesced row', async () => {
    const { r, h } = await started();
    expect(await h.callTool('acme.probe', 'probe.read', { op: 'aloop', n: 1000 }, { timeoutMs: 20_000 })).toEqual({ refused: 1000 });
    await h.stop('acme.probe'); // stop flushes the fold
    const rows = r.events.filter((e) => e.kind === 'mod.effect.refused');
    expect(rows.filter((e) => !e.payload.coalesced)).toHaveLength(8);
    const co = rows.filter((e) => e.payload.coalesced);
    expect(co).toHaveLength(1);
    expect(co[0]!.payload).toMatchObject({ name: 'acme.probe', count: 992, byKey: { 'approve||approve': 992 }, otherKeys: 0, distinct: 1 });
  }, 30_000);

  it('R2-2: 10 000 rotating relay-miss names fold into one coalesced row under 4 KiB (16 keys + otherNames + distinct)', async () => {
    const r = rig();
    cleanups.push(r.cleanup);
    const { h } = host(r, { launcher: unsandboxedModLauncher });
    cleanups.push(() => h.stopAll());
    for (let i = 0; i < 10_000; i++) await h.admit(`acme.n${i}`).catch(() => undefined);
    h.flushRelayMisses();
    const co = r.events.filter((e) => e.kind === 'manifest.refuse' && e.payload.coalesced);
    expect(co).toHaveLength(1);
    const p = co[0]!.payload as { count: number; byName: Record<string, number>; otherNames: number; distinct: number; distinctCapped?: boolean };
    expect(p.count).toBe(10_000 - 8);
    expect(Object.keys(p.byName)).toHaveLength(16);
    expect(p.otherNames).toBe(10_000 - 8 - 16);
    expect(p.distinct).toBe(1024);
    expect(p.distinctCapped).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThan(4096);
  }, 60_000);

  it('Aegis low: a kernel-side refusal reaches the mod with its code and reason only — never its message or wrapped data', async () => {
    const written: string[] = [];
    const stdin = new Writable({ write: (c, _e, cb) => (written.push(String(c)), cb()) });
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough() }) as unknown as ChildProcess;
    const ch = new ModChannel(child, async () => {
      throw new RefusedError(refuse({ code: 'ENGINE', data: { reason: 'anchor-failed', path: '/Users/secret/.gnomon/keys', error: 'EACCES /Users/secret' } }), 'anchor write failed at /Users/secret/.gnomon/anchor: EACCES');
    });
    stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'kernel.call', params: { verb: 'log.append', params: {} } })}\n`);
    for (let i = 0; i < 20 && !written.length; i++) await new Promise((res) => setTimeout(res, 10));
    const reply = JSON.parse(written[0]!) as { error: { message: string; data: { code: string; data: Record<string, unknown> } } };
    expect(reply.error.message).toBe('refused ENGINE (anchor-failed)');
    expect(reply.error.data).toMatchObject({ code: 'ENGINE', data: { reason: 'anchor-failed' } });
    expect(JSON.stringify(reply)).not.toContain('secret');
    ch.close(new Error('done'));
  });

  it('T-2026-11-26-003: a kernel.call reply over the 4 MiB frame gets a FRAME error reply within milliseconds (never dropped to the timeout)', async () => {
    const written: string[] = [];
    const stdin = new Writable({ write: (c, _e, cb) => (written.push(String(c)), cb()) });
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough() }) as unknown as ChildProcess;
    // a log.read page of about 5 MiB (the shape the unbounded test log produced: rows of many ops)
    const page = { rows: Array.from({ length: 1_000 }, (_, i) => ({ seq: i, payload: { ops: 'x'.repeat(5_300) } })) };
    expect(Buffer.byteLength(JSON.stringify(page))).toBeGreaterThan(4 * 1024 * 1024);
    let calls = 0;
    const ch = new ModChannel(child, async (method, params) => (calls++, method === 'kernel.call' && params.verb === 'log.read' ? page : { ok: true }));
    const t0 = Date.now();
    stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'kernel.call', params: { verb: 'log.read', params: {} } })}\n`);
    for (let i = 0; i < 200 && !written.length; i++) await new Promise((res) => setTimeout(res, 5));
    const ms = Date.now() - t0;
    expect(written).toHaveLength(1);
    expect(ms).toBeLessThan(500);
    const reply = JSON.parse(written[0]!) as { id: number; result?: unknown; error: { code: number; message: string; data: { code: string; data: Record<string, unknown> } } };
    expect(reply.id).toBe(7);
    expect(reply).not.toHaveProperty('result');
    expect(reply.error.data).toMatchObject({ code: 'BAD_REQUEST', data: { modCode: 'FRAME', why: 'too-large', maxBytes: 4 * 1024 * 1024 } });
    expect(Buffer.byteLength(written[0]!)).toBeLessThan(1024);
    expect(ch.protocolErrors).toBe(1);
    // the channel still answers the next call
    stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'kernel.call', params: { verb: 'state.get', params: {} } })}\n`);
    for (let i = 0; i < 200 && written.length < 2; i++) await new Promise((res) => setTimeout(res, 5));
    expect(JSON.parse(written[1]!)).toMatchObject({ id: 8, result: { ok: true } });
    expect(calls).toBe(2);
    ch.close(new Error('done'));
  });

  it('T-2026-11-26-003: a host → mod request that cannot be framed (oversize or not JSON) is rejected FRAME at once; nothing is written', async () => {
    const written: string[] = [];
    const stdin = new Writable({ write: (c, _e, cb) => (written.push(String(c)), cb()) });
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough() }) as unknown as ChildProcess;
    const ch = new ModChannel(child, async () => ({}));
    await expect(ch.request('view.render', { big: 'x'.repeat(4 * 1024 * 1024 + 1) })).rejects.toMatchObject({ modCode: 'FRAME', detail: { why: 'too-large' } });
    await expect(ch.request('view.render', { n: 1n } as never)).rejects.toMatchObject({ modCode: 'FRAME', detail: { why: 'not-json' } });
    expect(written).toEqual([]);
    ch.close(new Error('done'));
  });
});

describe('M1.11 slice 3 (named, not built)', () => {
  it.todo('slice 3: spend from the caller permit and session principals for kernel.call session.send (M1.7 session principals; G-ABI-02 mod column)');
  it.todo('slice 3: mod.repinned (dev re-pin) and the rollback re-pin of a running mod (G-MOD-08)');
  it.todo('slice 3: dev mode cards, 8 h expiry scheduling, cwd/worktree exclusion, widening card in dev mode, dev badge (G-MOD-09, G-MOD-11)');
  it.todo('slice 3: gnomon-mods MCP bridge per session writing inject.receipt (§3.8)');
  it.todo('slice 3: gnomon mod new|types|test|inspect|install|link|unlink|dev|diff|rollback + fixtures→golden renders (G-MOD-04)');
  it.todo('slice 3: kit Image via /blob and Canvas host-owned surface in the GUI; overlay rules for card.*/status.mod (G-MOD-06, G-MOD-07, G-MOD-10)');
  it.todo('slice 3 (Aegis C4): /blob serving opens blobs/ files O_NOFOLLOW and re-hashes before serving');
  it.todo('slice 3: mod.command relay from a GUI needs a provable user gesture (§11.5; M1.10)');
  it.todo('slice 4: host-filled Tier 0 persona templates (#workshop-mod and its feed: test/workshop-mod.test.ts)');
});
