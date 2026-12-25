/**
 * @symbol #app-socket
 *
 * #app-socket, Aegis L3: a check A that fails with requirement-failed is answered retry, and its first failure is recorded as
 * nothing, because an app in the middle of an update fails it. The same app failing again more than a few minutes after its
 * first failure is not an update any more: its row is written (wrong-program) so the person sees a program that keeps trying
 * with the key.
 * One watch per host: the map holds the first failure of each app, the time is the host's clock. A sign-in forgets the app
 * (forget), so a failure after a successful sign-in starts again as a first failure.
 */

/** A few minutes: longer than an app update takes to finish (the first failure is the update's, the repeat is not). */
export const REQUIREMENT_RECORD_AFTER_MS = 5 * 60 * 1000;

export class RequirementWatch {
  readonly #now: () => number;
  readonly #afterMs: number;
  readonly #first = new Map<string, number>();

  constructor(now: () => number, afterMs: number = REQUIREMENT_RECORD_AFTER_MS) {
    this.#now = now;
    this.#afterMs = afterMs;
  }

  /**
   * The app's requirement check failed now. True when its row should be written: this is a repeat, and the gap since its
   * first failure is at least afterMs. A clock set back counts as due (the same rule as the other gaps).
   */
  failed(appId: string): boolean {
    const t = this.#now();
    const first = this.#first.get(appId);
    if (first === undefined) {
      this.#first.set(appId, t);
      return false;
    }
    const gap = t - first;
    return gap < 0 || gap >= this.#afterMs;
  }

  /**
   * The app signed in: its first failure is forgotten, so its next failure is a first one again (Aegis N1). A failure of
   * an update is then never held against an app for a later update, however long after.
   */
  forget(appId: string): void {
    this.#first.delete(appId);
  }
}
