/**
 * @symbol #app-link-certificate
 *
 * #app-link-certificate (app key design 2.2, Aegis rule 8 and rule 5 of the wiring; step 3). Keeps the kernel's
 * certificate for the app socket, renewed in memory so the link works past the certificate's own lifetime (24 hours;
 * the kernel's helper issues it, `kernel.cert`).
 *
 *   - identity() is the certificate the handshake signs with, or null when there is none that is still valid. The
 *     socket answers nothing that needs a certificate while identity() is null (AppConnection answers UNAVAILABLE).
 *   - A renewal starts when less than APP_CERT_RENEW_LEFT_MS remains, and at most one try is made per try gap:
 *     APP_CERT_TRY_GAP_MS, or APP_CERT_FIRST_TRY_GAP_MS while no certificate is held at all. A try that fails leaves the
 *     old certificate in place until its own end.
 *   - A check runs every APP_CERT_CHECK_MS. A gap between two checks much longer than that is a sleep, and is not a
 *     reason to renew by itself: the renew window is read again after it, so a Mac that woke with less than the window
 *     left is renewed, and one with plenty of validity left is not.
 *   - The expiry is read from the signed bytes' own `expiresAt`, never from the local clock or the helper's reply.
 *
 * Pure apart from the injected clock, schedule and fetch. Nothing here logs.
 */
import { parseKernelCert, type KernelCertRecord } from '../identity/kernel-custody.js';
import type { AppServerIdentity } from './channel.js';

/** Renew when this much validity is left. */
export const APP_CERT_RENEW_LEFT_MS = 6 * 60 * 60 * 1000;
/** At most one renewal try per this span (a failing helper is not asked in a loop). */
export const APP_CERT_TRY_GAP_MS = 30 * 60 * 1000;
/**
 * The gap while no certificate is held, or the one held has ended (the first try, or every try since a start failed, or
 * the tries after the end): the pairing waits on it, so it is the periodic check's own span, not the 30-minute renewal
 * gap. A failing helper is still asked at most once a minute.
 */
export const APP_CERT_FIRST_TRY_GAP_MS = 60 * 1000;
/** The periodic check; a longer gap between two checks is taken as a sleep. */
export const APP_CERT_CHECK_MS = 60 * 1000;

/** One certificate as the kernel holds it: the record the helper signed, and the kernel's own identity for it. */
export interface AppCertificateGrant {
  readonly record: KernelCertRecord;
  /** The handshake identity built from the record (the daemon's AppServerSource.identity). */
  readonly identity: AppServerIdentity;
}

/** One renewal try: a certificate, or null (refused, or no helper). */
export type AppCertificateFetch = () => AppCertificateGrant | null | Promise<AppCertificateGrant | null>;

export interface AppCertificateOptions {
  readonly fetch: AppCertificateFetch;
  readonly now: () => number;
  /** Schedules a one-shot callback; the default is setTimeout, unref'd. */
  readonly schedule?: (fn: () => void, ms: number) => { cancel(): void };
  /** Called after each try and each change: the link re-checks its socket. */
  readonly onChange?: () => void;
}

/** The certificate's end, from its signed bytes; null when they cannot be read. */
export function certificateEndMs(record: KernelCertRecord): number | null {
  const row = parseKernelCert(record);
  if (!row) return null;
  const end = Date.parse(String((row as { expiresAt?: unknown }).expiresAt));
  return Number.isFinite(end) ? end : null;
}

const defaultSchedule = (fn: () => void, ms: number): { cancel(): void } => {
  const t = setTimeout(fn, Math.min(ms, 2 ** 31 - 1));
  t.unref();
  return { cancel: () => clearTimeout(t) };
};

export class AppCertificate {
  readonly #o: AppCertificateOptions;
  readonly #schedule: (fn: () => void, ms: number) => { cancel(): void };
  #current: { grant: AppCertificateGrant; endMs: number } | null = null;
  #lastTryAt = Number.NEGATIVE_INFINITY;
  #timer: { cancel(): void } | null = null;
  #trying = false;
  #stopped = false;

  constructor(o: AppCertificateOptions) {
    this.#o = o;
    this.#schedule = o.schedule ?? defaultSchedule;
  }

  /** The certificate the handshake signs with now, or null. Never the one past its own end. */
  identity(): AppCertificateGrant | null {
    if (!this.#current) return null;
    return this.#o.now() < this.#current.endMs ? this.#current.grant : null;
  }

  /** The certificate's end in ms, or null when none is held. */
  expiresAtMs(): number | null {
    return this.#current?.endMs ?? null;
  }

  /** Start the periodic check and the first renewal if one is due. */
  start(): void {
    this.#stopped = false;
    void this.check();
  }

  /** Stop the timer; a try in flight finishes and is ignored. */
  stop(): void {
    this.#stopped = true;
    this.#timer?.cancel();
    this.#timer = null;
  }

  /** One check: renew when due and allowed, then schedule the next one. */
  async check(): Promise<void> {
    if (this.#stopped) return;
    this.#timer?.cancel();
    const now = this.#o.now();
    const left = this.#current ? this.#current.endMs - now : -1;
    const due = this.#current === null || left < APP_CERT_RENEW_LEFT_MS;
    // the next check is set before any renewal, so its timing never depends on how long the helper takes
    this.#timer = this.#schedule(() => void this.check(), APP_CERT_CHECK_MS);
    // a clock set back counts as due: the try gap holds a try only for a step forward that has not yet passed
    const sinceTry = now - this.#lastTryAt;
    // the gap is chosen by what is left: a certificate that has ended (left <= 0, or none held) is tried at the first-try gap
    const tryGap = left <= 0 ? APP_CERT_FIRST_TRY_GAP_MS : APP_CERT_TRY_GAP_MS;
    if (due && !this.#trying && (sinceTry < 0 || sinceTry >= tryGap)) await this.#renew(now);
  }

  async #renew(now: number): Promise<void> {
    this.#trying = true;
    this.#lastTryAt = now;
    try {
      const got = await this.#o.fetch();
      if (this.#stopped) return;
      const endMs = got ? certificateEndMs(got.record) : null;
      if (got && endMs !== null && endMs > now) this.#current = { grant: got, endMs };
      this.#o.onChange?.();
    } catch {
      this.#o.onChange?.();
    } finally {
      this.#trying = false;
    }
  }
}
