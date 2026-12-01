/**
 * @symbol #session-egress
 *
 * Peer attribution for the guarded session's egress proxy (8.2.4 D4 chunk D2, arky-d4-plan §2e, Addendum 6). Which
 * processes own the CLIENT end of a loopback TCP connection to the proxy: `/usr/sbin/lsof -nP
 * -iTCP@127.0.0.1:<clientPort> -sTCP:ESTABLISHED -Fp`, minus the kernel's own pid (it owns the accepted end).
 *
 * FAIL CLOSED: an lsof error, a timeout or no owner is `[]`, which the proxy policy refuses (`no-owner`). Several
 * owners (an inherited fd) are all returned; the policy needs EVERY one to be the claude pid.
 *
 * The libproc seam (Addendum 6: lsof p95 measured 110–196 ms, over the 150 ms target at times): `PeerPidSource` is
 * the interface the proxy takes, so a libproc helper (proc_pidfdinfo PROC_PIDFDSOCKETINFO over this uid's pids, in
 * GnomonHelper or the spawn-sweep native helper) can replace `lsofPeerPids` without touching the policy.
 */
import { execFile } from 'node:child_process';

/** The owning pids of the client end at `clientPort` (fail closed: [] on any error). */
export type PeerPidSource = (clientPort: number) => Promise<readonly number[]>;

export const LSOF = '/usr/sbin/lsof';
export const LSOF_TIMEOUT_MS = 5_000;

/** The lsof argv for one client port (exported for the test). */
export function lsofPeerArgs(clientPort: number): string[] {
  return ['-nP', `-iTCP@127.0.0.1:${clientPort}`, '-sTCP:ESTABLISHED', '-Fp'];
}

/**
 * Parse lsof `-Fp` output: one `p<pid>` line per process (other field lines ignored). Distinct, positive integers
 * only, in first-seen order, minus `excludePid`. A malformed `p` line is dropped (never a guessed pid).
 */
export function parseLsofPids(stdout: string, excludePid: number): number[] {
  const out: number[] = [];
  for (const line of stdout.split('\n')) {
    const m = /^p(\d{1,10})\s*$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === excludePid || out.includes(pid)) continue;
    out.push(pid);
  }
  return out;
}

/** The lsof form. `run` is a seam (tests); the default runs /usr/sbin/lsof with a timeout. */
export function lsofPeerPids(o: { excludePid?: number; run?: (file: string, args: string[]) => Promise<{ stdout: string; error: boolean }> } = {}): PeerPidSource {
  const exclude = o.excludePid ?? process.pid;
  const run =
    o.run ??
    ((file: string, args: string[]) =>
      new Promise<{ stdout: string; error: boolean }>((resolve) => {
        execFile(file, args, { timeout: LSOF_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout) => {
          // lsof exits 1 when nothing matched: that is "no owner", the same [] as an error
          resolve({ stdout: String(stdout ?? ''), error: err !== null && (err as { code?: unknown }).code !== 1 });
        });
      }));
  return async (clientPort: number) => {
    if (!Number.isInteger(clientPort) || clientPort <= 0 || clientPort > 65535) return [];
    try {
      const r = await run(LSOF, lsofPeerArgs(clientPort));
      if (r.error) return [];
      return parseLsofPids(r.stdout, exclude);
    } catch {
      return [];
    }
  };
}

/** The darwin default (lsof today; the libproc helper replaces it behind PeerPidSource). */
export const peerPids: PeerPidSource = (clientPort) => lsofPeerPids()(clientPort);
