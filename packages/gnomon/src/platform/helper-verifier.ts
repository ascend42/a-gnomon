/**
 * @symbol #identity
 *
 * #identity platform backend (M1.3 slice 1 round 2, reviewer R6): how the
 * kernel checks that a file — and, after spawn, a running process — is the
 * signed helper. One verifier per platform, chosen by `helperVerifierFor`
 * with the platform passed as data (the pattern of processControlFor):
 *
 *   darwin  `codesign --verify --strict -R=<HELPER_REQUIREMENT>` on the file,
 *           and on the child's pid right after spawn (dynamic validity)
 *   win32   unavailable until the Rust helper (P8-D71, parity phase P8-D78)
 *   linux   unavailable (no signed helper on Linux in 8.0)
 *
 * An unavailable verifier refuses every helper: fail closed.
 */
import { spawn, spawnSync } from 'node:child_process';

export interface PlatformHelperVerifier {
  readonly kind: 'codesign' | 'unavailable' | 'dev-test';
  /** true = the file at `exe` satisfies `requirement`. */
  verifyFile(exe: string, requirement: string): boolean;
  /** true = the RUNNING process `pid` satisfies `requirement` (null: the platform cannot check). */
  verifyPid(pid: number, requirement: string): boolean | null;
  /**
   * The same check, without blocking the main thread (the app-check path only). Resolves false on a refusal, a timeout, an
   * abort or an error, and kills its own child in each of those cases. Resolves false too where the platform cannot check.
   */
  verifyPidAsync(pid: number, requirement: string, o: { timeoutMs: number; signal?: AbortSignal }): Promise<boolean>;
  /** Why it refused (for the error message). */
  readonly why: string;
}

const darwinCodesign: PlatformHelperVerifier = Object.freeze({
  kind: 'codesign' as const,
  why: 'does not satisfy the code-signing requirement',
  verifyFile(exe: string, requirement: string): boolean {
    const r = spawnSync('/usr/bin/codesign', ['--verify', '--strict', `-R=${requirement}`, exe], { encoding: 'utf8', timeout: 30_000 });
    return r.status === 0;
  },
  verifyPid(pid: number, requirement: string): boolean {
    // cwd '/' (Aegis round 3): a bare numeric argument must never resolve to a file named <pid> in the cwd
    const r = spawnSync('/usr/bin/codesign', ['--verify', `-R=${requirement}`, String(pid)], { encoding: 'utf8', timeout: 30_000, cwd: '/' });
    return r.status === 0;
  },
  verifyPidAsync(pid: number, requirement: string, o: { timeoutMs: number; signal?: AbortSignal }): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      if (o.signal?.aborted) return resolve(false);
      // the same argv and cwd as verifyPid: a bare numeric argument never resolves to a file in the working directory
      const child = spawn('/usr/bin/codesign', ['--verify', `-R=${requirement}`, String(pid)], { cwd: '/', stdio: ['ignore', 'ignore', 'ignore'] });
      let done = false;
      const finish = (ok: boolean): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        o.signal?.removeEventListener('abort', onAbort);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        resolve(ok);
      };
      const onAbort = (): void => finish(false);
      const timer = setTimeout(() => finish(false), o.timeoutMs);
      o.signal?.addEventListener('abort', onAbort, { once: true });
      child.once('error', () => finish(false));
      child.once('close', (code) => finish(code === 0));
    });
  },
});

function unavailable(platform: string): PlatformHelperVerifier {
  return Object.freeze({
    kind: 'unavailable' as const,
    why: `has no signed-helper check on ${platform} yet (Windows parity phase, P8-D78)`,
    verifyFile: () => false,
    verifyPid: () => false,
    verifyPidAsync: () => Promise.resolve(false),
  });
}

export function helperVerifierFor(platform: string): PlatformHelperVerifier {
  return platform === 'darwin' ? darwinCodesign : unavailable(platform);
}
