/**
 * @symbol #net-guard
 * @aspect ~no-egress-when-tainted
 * @flow $tainted-egress-guard
 *
 * The net guard (8.2.4 D4 chunk D3; arky-d4-plan §2a–2c, §2g, §2h, both addenda; spec §3.4.6). A tainted Claude
 * session cannot have its running sandbox tightened (nested sandbox_apply is refused), so the kernel moves it to the
 * GUARDED profile by a respawn: it holds the session, ends the turn, kills the old process tree, sweeps the spawn's
 * marked processes, starts a per-session egress proxy and `--resume`s the same hsid and uuid under the guarded profile
 * (outbound only to the proxy port and the kernel socket; the proxy admits only the claude pid to the API hosts).
 *
 * States (`Session.netGuard`, status.sessions[].outside.netGuard):
 *   off          clean, or the guard stood down (the session ended)
 *   arming       set in #intake's synchronous prefix at the first intake: from that tick EVERY can_use_tool is held
 *   on           the guarded respawn verified (profile hash, init, a claude-pid CONNECT): session.netguard{on}
 *   failed       the respawn did not verify: the session ends `netguard-failed` (§2h); no lifts, ever
 *   unavailable  no guard backend (win32, linux, a darwin host below the floor): the 8.2.4 clamps, no lifts
 *
 * This module holds the pure parts and the sweep loop; the supervisor runs the sequence (it owns the session, the
 * child and the spawn path). NEVER-KILL RULE (2026-12-01 incident): the sweep signals only pids `sweepCandidates`
 * attributes to THIS session's recorded spawn (ancestry AND marker-denied AND control-allowed); any marker-matching
 * process it cannot attribute (`unattributed > 0`) fails the guard `sweep-not-empty` and is never signalled.
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { localHmOf } from './taint.js';
import { ORPHAN_KILLS_ENABLED, ORPHAN_MAX, sweepCandidates, type KillAnswer, type KillTarget, type ProcSource, type SpawnRecord } from '../../platform/darwin/spawn-sweep.js';

export type NetGuardState = 'off' | 'arming' | 'on' | 'failed' | 'unavailable';
/** session.netguard{why} for a failed guard (contracts NET_GUARD_REASONS minus `ended`, the off reason) */
export type NetGuardFailWhy = 'sweep-not-empty' | 'proxy-failed' | 'spawn-failed' | 'profile-mismatch' | 'no-init' | 'no-connect' | 'resume-changed';

/** §2c step 2 (Luna's register: what happened, plainly): the line every held request is denied with at the respawn. */
export const NETGUARD_RESPAWN_LINE = 'Not run: Gnomon is restarting this session without network. Wait for the next message; then use gnomon_run for anything that needs network.';
/** The kernel reason code on those denials (session.inject{why}) and on the old process's stop (session.exited{reason}). */
export const NETGUARD_RESPAWN_WHY = 'netguard-respawn';
/** §2h: the stop reason of a session whose guard failed (session.exited{reason}). */
export const NETGUARD_FAILED_REASON = 'netguard-failed';
/** §2c step 4: re-sweep until empty or this many ms pass (then `failed`). */
export const NETGUARD_SWEEP_MS = 5_000;
/** §2c step 7: how long the respawn has to send init and make its first claude-pid CONNECT. */
export const NETGUARD_VERIFY_MS = 60_000;
/** D8: the first-party Paradigm server of a guarded session stamps what it writes (paradigm-mcp utils/provenance.ts). */
export const PROVENANCE_ENV = 'PARADIGM_PROVENANCE';
export const PROVENANCE_OUTSIDE = 'outside-text';

/**
 * §2c step 8 (Luna D9 §2, A3): the kernel-origin continue turn after `on`. `phrase` is the latest intake's phrase
 * (taint.ts intakePhrase), so a file or a search reads right; with none (a kept-sentence cause) the parenthesis goes.
 */
export function netGuardContinueText(phrase: string | null): string {
  return `Gnomon restarted this session without network because outside text came in${phrase ? ` (${phrase})` : ''}. The conversation is the same. Commands now run with no network: when one needs it (an install, a download, git fetch or push, gh), call gnomon_run with the command and the human decides. Any command that was running before the restart was stopped; run it again if you still need it. Carry on with the task.`;
}

/** §2h (Luna D9 §5): the netguard-resume card's title tail (its own kind; the GUI labels the keys by op). */
export const NETGUARD_RESUME_TITLE = "couldn't restart without network";
/** Luna D9 §5 kernel lines: `[title, k-line, body]`. `name` is the session's name when the kernel knows it. */
export function netGuardResumeLines(why: NetGuardFailWhy, o: { name?: string | null; at?: string | null } = {}): string[] {
  const hm = o.at ? localHmOf(o.at) : null;
  return [
    `${o.name || 'This session'} ${NETGUARD_RESUME_TITLE}`,
    `stopped${hm ? ` ${hm}` : ''} · ${NETGUARD_FAIL_WORDS[why]}`,
    'Gnomon stopped the session so nothing would run with network after outside text came in. Nothing runs until you choose.',
  ];
}
/** Luna D9 §1c: why a restart without network failed (the GUI's `<why>`). */
export const NETGUARD_FAIL_WORDS: Readonly<Record<NetGuardFailWhy, string>> = Object.freeze({
  'sweep-not-empty': 'a process from before the restart was still running',
  'proxy-failed': "Claude's connection to Anthropic couldn't be set up",
  'spawn-failed': "the restarted session didn't start",
  'profile-mismatch': "the restarted session didn't have the no-network sandbox",
  'no-init': "the restarted session didn't answer within a minute",
  'no-connect': "the restarted session didn't reach Anthropic",
  'resume-changed': "settings or the repo's git state changed during the restart",
});

/** §2a: whether this host has a guard backend (darwin at or above the sandbox floor). Others are `unavailable`. */
export function netGuardBackend(platform: string, floorOk: boolean): boolean {
  return platform === 'darwin' && floorOk;
}

/** Addendum 2: one spawn's marker (read-denied by its profile) and control (readable) files, in a kernel-owned dir. */
export interface SpawnMarker {
  markerPath: string;
  controlPath: string;
}

/**
 * Make a fresh marker pair under `dir` (the session's kernel dir, `<home>/sessions/<short>/`: readable by the session
 * through homeReadable, never writable, since every write is deny-by-default and the home is not a write root).
 * Earlier spawns' files in `dir` are removed first (a respawn's marker is new; the old one's processes are gone).
 */
export function makeSpawnMarker(dir: string): SpawnMarker {
  const d = path.join(dir, 'spawn');
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  for (const n of fs.readdirSync(d)) if (/^(marker|control)-[0-9a-f]{32}$/.test(n)) fs.rmSync(path.join(d, n), { force: true });
  const nonce = randomBytes(16).toString('hex');
  const markerPath = path.join(d, `marker-${nonce}`);
  const controlPath = path.join(d, `control-${nonce}`);
  fs.writeFileSync(markerPath, 'gnomon spawn marker\n', { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(controlPath, 'gnomon spawn control\n', { mode: 0o600, flag: 'wx' });
  return { markerPath, controlPath };
}

/** D8: the first-party Paradigm server's entry gains PARADIGM_PROVENANCE=outside-text (absent server: unchanged). */
export function withProvenance(servers: Record<string, unknown>, name: string): Record<string, unknown> {
  const e = servers[name];
  if (e === null || typeof e !== 'object' || Array.isArray(e)) return servers;
  const entry = e as Record<string, unknown>;
  const env = entry.env !== null && typeof entry.env === 'object' && !Array.isArray(entry.env) ? (entry.env as Record<string, string>) : {};
  return { ...servers, [name]: { ...entry, env: { ...env, [PROVENANCE_ENV]: PROVENANCE_OUTSIDE } } };
}

/**
 * §2e rule 2 (decision F4): the hosts of the http and sse MCP servers in a session's composed mcp.json. Only an entry
 * whose type is http or sse (or that has a url and no command) with an https URL counts; a URL that does not parse is
 * left out (fail closed: the proxy refuses it).
 */
export function mcpHostsOf(servers: Record<string, unknown>): Set<string> {
  const out = new Set<string>();
  for (const v of Object.values(servers)) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) continue;
    const e = v as Record<string, unknown>;
    const remote = e.type === 'http' || e.type === 'sse' || (typeof e.url === 'string' && e.command === undefined);
    if (!remote || typeof e.url !== 'string') continue;
    try {
      const u = new URL(e.url);
      if (u.protocol === 'https:' && u.hostname) out.add(u.hostname.toLowerCase());
    } catch {
      /* not a URL: never allowed */
    }
  }
  return out;
}

/** §2g: the host a WebFetch input names (its url's hostname), or null. */
export function webFetchHost(input: Record<string, unknown>): string | null {
  if (typeof input.url !== 'string') return null;
  try {
    const u = new URL(input.url);
    return u.hostname ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** One process the sweep killed (Aegis 824 Q1 (6)): the caller writes one ledger row per record. */
export interface KillRecord {
  pid: number;
  startUs: number;
  /** attributed = in the spawn's tree or group; orphan = marker identity only (ORPHAN_KILLS_ENABLED) */
  kind: 'attributed' | 'orphan';
}

export type SweepOutcome =
  | { ok: true; killed: number[]; kills: KillRecord[] }
  | { ok: false; killed: number[]; kills: KillRecord[]; unattributed: number; reason: string };

/**
 * §2c step 4 (Addendum 2, the incident rule): sweep until no attributed candidate is left or `ms` passes. Each round
 * kills ONLY `sweepCandidates`' candidates (pids proven to be this spawn's), then fails when any marker-matching
 * process could not be attributed (`unattributed > 0`): those are never signalled. A source that fails is a failure.
 *
 * Aegis 824 M5: when the source carries the helper's kill op, the kill happens INSIDE the helper, which re-checks
 * start time and both sandbox_check answers right before kill(2). `o.kill` (a plain pid kill) is used only for a
 * source with no kill op (test fakes), and never for an orphan.
 * Aegis 824 Q1: more than ORPHAN_MAX unattributed processes fails with nothing killed. Orphans (start-bounded,
 * marker identity) are killed only when ORPHAN_KILLS_ENABLED (`orphanKills` overrides it for the test).
 */
export async function sweepSpawn(
  rec: SpawnRecord,
  o: { source: ProcSource | null; kill?: (pid: number) => void; ms?: number; sleep?: (ms: number) => Promise<void>; orphanKills?: boolean },
): Promise<SweepOutcome> {
  const killed: number[] = [];
  const kills: KillRecord[] = [];
  const fail = (reason: string, unattributed = 0): SweepOutcome => ({ ok: false, killed, kills, unattributed, reason });
  if (!o.source) return fail('no sweep helper ships with this build');
  const source = o.source;
  const orphanKills = o.orphanKills ?? ORPHAN_KILLS_ENABLED;
  const until = Date.now() + (o.ms ?? NETGUARD_SWEEP_MS);
  const gap = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (;;) {
    const r = await sweepCandidates(rec, { source });
    if (!r.ok) return fail(r.reason);
    if (r.unattributed > ORPHAN_MAX) return fail('too many unattributed marked processes', r.unattributed);
    const takeOrphans = orphanKills && r.unattributed > 0 && r.orphans.length === r.unattributed && source.kill !== undefined;
    const want: Array<KillTarget & { kind: KillRecord['kind'] }> = [...r.targets.map((t) => ({ ...t, kind: 'attributed' as const })), ...(takeOrphans ? r.orphans.map((t) => ({ ...t, kind: 'orphan' as const })) : [])];
    if (want.length) {
      if (source.kill) {
        let answers: KillAnswer[];
        try {
          answers = await source.kill(fs.realpathSync.native(rec.markerPath), fs.realpathSync.native(rec.controlPath), want);
        } catch (err) {
          return fail(`sweep helper kill failed: ${(err as Error).message.slice(0, 200)}`);
        }
        for (const a of answers) {
          if (!a.killed) continue;
          const w = want.find((x) => x.pid === a.pid && x.startUs === a.startUs);
          if (!w) continue;
          killed.push(a.pid);
          kills.push({ pid: a.pid, startUs: a.startUs, kind: w.kind });
        }
      } else if (o.kill) {
        for (const t of r.targets) {
          o.kill(t.pid);
          killed.push(t.pid);
          kills.push({ pid: t.pid, startUs: t.startUs, kind: 'attributed' });
        }
      } else return fail('the sweep source has no kill op');
    }
    if (r.unattributed > 0 && !takeOrphans) return fail('unattributed marked processes', r.unattributed);
    if (want.length === 0) return { ok: true, killed, kills };
    if (Date.now() >= until) return fail('candidates survived the sweep');
    await gap(100);
  }
}
