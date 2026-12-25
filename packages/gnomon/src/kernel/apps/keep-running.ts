/**
 * @symbol #app-host
 *
 * #app-host keepRunning (contracts APP_SETTINGS, the global `keepRunning`, default off): while at least one app is
 * connected, with keepRunning on and connect on, the kernel holds its idle exit. One hold at a time: taken when the want
 * turns on, released when it turns off (the last app goes, the setting goes off, connect goes off, or the host stops).
 * The hold is the daemon's own (IdleMonitor.hold), so the idle timer waits for it like it waits for a session.
 */
export class AppKeepRunning {
  readonly #hold: () => () => void;
  #release: (() => void) | null = null;

  constructor(hold: () => () => void) {
    this.#hold = hold;
  }

  /** Holds the idle exit while `want`; idempotent, so a call with the same want changes nothing. */
  set(want: boolean): void {
    if (want && this.#release === null) this.#release = this.#hold();
    else if (!want && this.#release !== null) {
      const release = this.#release;
      this.#release = null;
      release();
    }
  }

  /** Whether a hold is taken now. */
  get held(): boolean {
    return this.#release !== null;
  }
}
