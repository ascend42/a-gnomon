// @gnomon-platform: darwin, linux
/**
 * $daemon-lifecycle — descendant sweep on stop over REAL processes
 * (T-2026-10-19-009 item 1, Orca audit "Adopt 1"). A fake session leader
 * (spawned detached, its own group, as #session-runner does) starts a tool
 * child that calls setsid (Node `detached: true`) and ignores SIGTERM — the
 * group kill cannot reach it. Stopping the session must still kill it, using
 * the real POSIX process table (`ps`, async) and start-time witness, and
 * record `session.exited{tree:'exited'}`. POSIX-only: Windows has no ps or
 * process groups (job objects are the parity phase, P8-D78).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DaemonChildren, processControlFor } from '../src/kernel/lifecycle/index.js';

const leaders: ChildProcess[] = [];
const escaped: number[] = [];
afterEach(() => {
  for (const c of leaders.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  for (const pid of escaped.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
});

const GRANDCHILD = "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)";
const LEADER = `const {spawn}=require('node:child_process');const g=spawn(process.execPath,['-e',${JSON.stringify(GRANDCHILD)}],{detached:true,stdio:'ignore'});g.unref();process.stdout.write(String(g.pid)+'\\n');setInterval(()=>{},1000)`;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Running = the pid exists and is NOT a zombie. A killed member whose leader already exited is reparented to init
 * (launchd on darwin); until init reaps it, it is a zombie: dead, but `kill(pid, 0)` still succeeds. The reap cannot
 * shorten that window, it is init's. So "dead" is checked as "not running", and "reaped from the table" is waited for.
 */
function isRunning(pid: number): boolean {
  if (!isAlive(pid)) return false;
  const r = spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' } });
  if (r.status !== 0) return false; // left the table between the two reads
  return !r.stdout.trim().startsWith('Z');
}

/** Wait (bounded) for init to reap `pid` out of the process table; true when it is gone. */
async function reapedByInit(pid: number, ms = 10_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (isAlive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return !isAlive(pid);
}

describe('descendant sweep (real processes, POSIX)', () => {
  it('a tool child that ran setsid and ignores SIGTERM does not survive the session stop; tree verdict exited', async () => {
    const control = processControlFor();
    const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const children = new DaemonChildren({ append: async (kind, payload) => void rows.push({ kind, payload }), control, boot: 'boot-T', graceMs: 500 });
    const leader = spawn(process.execPath, ['-e', LEADER], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    leaders.push(leader);
    const gpid = await new Promise<number>((resolve, reject) => {
      let buf = '';
      leader.stdout!.on('data', (d: Buffer) => {
        buf += d.toString('utf8');
        if (buf.includes('\n')) resolve(Number(buf.trim()));
      });
      leader.once('exit', () => reject(new Error('leader exited early')));
    });
    escaped.push(gpid);
    expect(isAlive(gpid)).toBe(true);
    expect(control.probeGroup(gpid)).toBe('alive'); // its own group: a group kill of the leader misses it
    await children.track({ kind: 'session', child: leader, hsid: 'h-setsid' });
    const survivors = await children.stop(leader, 'session.stop');
    expect(survivors).toBe(false);
    expect(isRunning(gpid)).toBe(false); // killed by the time stop returns (a zombie awaiting init is dead)
    expect(await reapedByInit(gpid)).toBe(true);
    expect(rows.find((r) => r.kind === 'session.exited')!.payload).toMatchObject({ hsid: 'h-setsid', reason: 'session.stop', tree: 'exited' });
  }, 20_000);

  it('T-2026-11-28-007: a leader that exits on its own leaves a SIGTERM-ignoring group member; it is reaped before the exit row', async () => {
    const control = processControlFor();
    const rows: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const children = new DaemonChildren({ append: async (kind, payload) => void rows.push({ kind, payload }), control, boot: 'boot-T', graceMs: 300 });
    // the member stays in the leader's group (no setsid); the leader prints its pid, waits for "go", then exits 0
    const EXITER = `const {spawn}=require('node:child_process');const g=spawn(process.execPath,['-e',${JSON.stringify(GRANDCHILD)}],{stdio:'ignore'});g.unref();process.stdout.write(String(g.pid)+'\\n');process.stdin.once('data',()=>process.exit(0))`;
    const leader = spawn(process.execPath, ['-e', EXITER], { detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
    leaders.push(leader);
    const gpid = await new Promise<number>((resolve, reject) => {
      let buf = '';
      leader.stdout!.on('data', (d: Buffer) => {
        buf += d.toString('utf8');
        if (buf.includes('\n')) resolve(Number(buf.trim()));
      });
      leader.once('exit', () => reject(new Error('leader exited early')));
    });
    escaped.push(gpid);
    await children.track({ kind: 'session', child: leader, hsid: 'h-natural' });
    leader.stdin!.write('go\n');
    const end = Date.now() + 10_000;
    while (!rows.some((r) => r.kind === 'session.exited') && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    // at the exit row the member is no longer running and the group has nothing signallable left (a zombie-only group
    // probes 'zombie' since T-2026-11-29-003), so the row-time check is "not alive"
    expect(isRunning(gpid)).toBe(false);
    expect(control.probeGroup(leader.pid!)).not.toBe('alive');
    // once init has reaped the zombie, the group is gone outright
    expect(await reapedByInit(gpid)).toBe(true);
    expect(control.probeGroup(leader.pid!)).toBe('gone');
    expect(rows.find((r) => r.kind === 'session.exited')!.payload).toMatchObject({ hsid: 'h-natural', code: 0, tree: 'exited', treeDetail: 'group-reaped-after-exit' });
  }, 20_000);

  it.skipIf(!existsSync('/usr/bin/perl'))('T-2026-11-29-003: a group whose only member is a zombie probes zombie (never foreign or alive)', async () => {
    const control = processControlFor();
    // perl forks a child that leads its own group and exits at once; perl never waits, so the child stays a zombie
    const parent = spawn('/usr/bin/perl', ['-e', '$|=1; my $p = fork(); if (!$p) { setpgrp(0, 0); exit 0 } print "$p\\n"; sleep 30'], { stdio: ['ignore', 'pipe', 'ignore'] });
    leaders.push(parent);
    const zpid = await new Promise<number>((resolve, reject) => {
      let buf = '';
      parent.stdout!.on('data', (d: Buffer) => {
        buf += d.toString('utf8');
        if (buf.includes('\n')) resolve(Number(buf.trim()));
      });
      parent.once('exit', () => reject(new Error('parent exited early')));
    });
    const end = Date.now() + 10_000;
    const isZombieLeader = (): boolean => {
      const r = spawnSync('/bin/ps', ['-o', 'pgid=,stat=', '-p', String(zpid)], { encoding: 'utf8', env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' } });
      const [pg, st] = r.stdout.trim().split(/\s+/);
      return Number(pg) === zpid && (st ?? '').startsWith('Z');
    };
    while (!isZombieLeader() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(isZombieLeader()).toBe(true);
    expect(control.probeGroup(zpid)).toBe('zombie');
    parent.kill('SIGKILL'); // the zombie is reparented to init and reaped
    expect(await reapedByInit(zpid)).toBe(true);
    expect(control.probeGroup(zpid)).toBe('gone');
  }, 20_000);

  it('the real snapshot lists this process with its ppid and an lstart witness', async () => {
    const control = processControlFor();
    const rows = await control.snapshot!();
    expect(rows).not.toBeNull();
    const me = rows!.find((r) => r.pid === process.pid)!;
    expect(me.ppid).toBe(process.ppid);
    expect(me.start.startsWith('lstart:')).toBe(true);
  });
});
