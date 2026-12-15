/**
 * @symbol #config-prefs
 *
 * #config-prefs (spec §11.3, T-2026-12-15-003; reservation 8.3:linked-sessions): presentation preferences the kernel
 * holds per device. The page's origin changes at every kernel start (a new web port), so `localStorage` does not
 * survive one; the kernel's log does.
 *
 * A fold over the kernel-signed log, with no state of its own:
 *
 *   - `config.prefs{principal, deviceId, connId, rev, prefs}` (kernel principal, contracts validateKindPayload) carries
 *     the WHOLE object of one device. The latest row per device wins. A row that is not the kernel's, or whose payload
 *     is not the closed shape, is ignored (never invents a preference). So is a row whose envelope names another
 *     device than its payload, and a row whose rev is not higher than the rev held for that device (revs rise by
 *     one, so a replay in log order takes every row).
 *   - `seed` folds the rows read from the log at boot; `observe` keeps the fold current on every commit. A replay
 *     rebuilds the same object byte for byte, because each row holds all of it.
 *
 * `request(asker, payload)` serves the human's `log.append{kind:'request.config.prefs', payload:{base, set}}`. The
 * dispatcher routes it from a first-party gui or device human connection only (refused here again for any other
 * asker), and the asker's deviceId is the CONNECTION's, never a parameter: a device writes only its own object.
 * `request.config.prefs` is dispatcher-only and never a row. Nothing is written when the request is refused:
 *
 *   FORBIDDEN{matrix}         not the human, or not a gui or device credential
 *   FORBIDDEN{no-device}      the connection carries no device id
 *   BAD_REQUEST{bad-params}   not {base, set}; an unknown key; a value outside its closed set; a folder path that is
 *                             not absolute or that the §4.5 display sanitizer would change (refused, never stripped)
 *   BAD_REQUEST{stale-base}   `base` is not this device's current rev (data.rev names it)
 *   BAD_REQUEST{too-large}    the resulting object is over PREFS_MAX_BYTES of canonical JSON
 *   BAD_REQUEST{rate-limited} more than PREFS_WRITES_PER_MINUTE writes a minute, or CONFIG_PREFS_WRITES_PER_HOUR an
 *                             hour, for this DEVICE (data.retryAfterMs for the window that is full). The cap is the
 *                             device's, not the connection's: reconnecting does not reset it.
 *
 * On success ONE kernel-signed `config.prefs` row is appended, stamped with the connection's principal, deviceId and
 * connId, carrying the whole object and rev = previous + 1. A request that changes nothing writes no row and returns
 * `changed:false`. Writes are serialised, so two requests with the same `base` cannot both pass.
 *
 * PREFERENCES ARE DISPLAY STATE, NOT A CAPABILITY. The kernel never reads this fold to decide anything: no kernel
 * check, no voice capture or send, no permission depends on it. It has two readers (test/config-prefs-fence.test.ts
 * holds that): `forDevice`, which the dispatcher calls once, to fill the `auth` result of the device's own
 * connection, and `lookHint`, which the web endpoint calls once per launch of the device's own, to give the launch
 * grant a look hint (`day`, `night` or nothing) so the page's first frame has the chosen ground.
 * The voice keys are a selection only; the liability acknowledgement is a consent record and lives in
 * voice/liability-ack.ts, never here.
 */
import {
  CONFIG_PREFS_REQUEST,
  DEVICE_ID_PATTERN,
  PREFS_MAX_BYTES,
  PREFS_WRITES_PER_MINUTE,
  applyPrefsSet,
  canonicalJson,
  sanitizeDisplayText,
  validateConfigPrefsRequest,
  validateKindPayload,
  validatePrefs,
  type AuthPrefs,
  type ConfigPrefsRequest,
  type Prefs,
} from '@a-company/gnomon-contracts';
import { RpcRefusal } from '../socket/rpc.js';

export const CONFIG_PREFS_KIND = 'config.prefs' as const;
/** The persistent rows the fold reads at boot (log.read kinds). */
export const CONFIG_PREFS_SEED_KINDS: readonly string[] = Object.freeze([CONFIG_PREFS_KIND]);
/** Bounded memory: the devices whose object is held (the least recently written falls out and reads as defaults). */
export const CONFIG_PREFS_DEVICES_CAP = 1024;
/** The rate cap's short window: PREFS_WRITES_PER_MINUTE writes per device. */
export const CONFIG_PREFS_RATE_WINDOW_MS = 60_000;
/** The rate cap's long window: CONFIG_PREFS_WRITES_PER_HOUR writes per device. */
export const CONFIG_PREFS_HOUR_WINDOW_MS = 60 * 60_000;
export const CONFIG_PREFS_WRITES_PER_HOUR = 300;

export interface PrefsRow {
  kind: string;
  principal?: string;
  /** the row's envelope device, where the log gives one (a row whose payload names another device is ignored) */
  deviceId?: string;
  payload?: unknown;
}

export interface PrefsAsker {
  connId: string;
  principal: string | undefined;
  principalClass: string;
  credential: string | undefined;
  /** the connection's own device (a gui connection: the device that asked for the launch) */
  deviceId?: string;
}

export interface ConfigPrefsOptions {
  kernelPrincipal: string;
  /** append one kernel row (as the kernel principal); resolves once it is committed */
  append: (kind: typeof CONFIG_PREFS_KIND, payload: Record<string, unknown>, ids: { connId: string; deviceId: string }) => Promise<void>;
  /** Kernel clock (ms) for the rate cap. Default Date.now. */
  now?: () => number;
}

export interface PrefsWriteResult extends AuthPrefs {
  changed: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (reason: string, message: string, data?: Record<string, unknown>): RpcRefusal => new RpcRefusal('BAD_REQUEST', reason, `${CONFIG_PREFS_REQUEST}: ${message}`, data);

/** A folder path the §4.5 display sanitizer would change or flag is refused whole (never stripped). */
function folderPathClean(p: string): boolean {
  const s = sanitizeDisplayText(p);
  return s.text === p && s.flags.length === 0;
}

export class ConfigPrefs {
  readonly #o: ConfigPrefsOptions;
  /** deviceId → its latest row's {rev, prefs}; insertion order = write order */
  readonly #byDevice = new Map<string, { rev: number; prefs: Prefs }>();
  /**
   * deviceId → the kernel-clock times of its writes inside the hour window (at most CONFIG_PREFS_WRITES_PER_HOUR
   * each). Keyed by device, never by connection, and bounded like the fold: at most CONFIG_PREFS_DEVICES_CAP devices.
   */
  readonly #writes = new Map<string, number[]>();
  #tail: Promise<unknown> = Promise.resolve();

  constructor(o: ConfigPrefsOptions) {
    this.#o = o;
  }

  /** Boot: fold the `config.prefs` rows read from the log, in seq order. */
  seed(rows: Iterable<PrefsRow>): void {
    for (const r of rows) this.observe(r);
  }

  /** One committed row. Only the kernel's own, well-formed rows count. */
  observe(e: PrefsRow): void {
    if (e.kind !== CONFIG_PREFS_KIND || e.principal !== this.#o.kernelPrincipal || !isObj(e.payload)) return;
    if (validateKindPayload(CONFIG_PREFS_KIND, e.payload).length) return;
    const { deviceId, rev, prefs } = e.payload as { deviceId: string; rev: number; prefs: Prefs };
    if (e.deviceId !== undefined && e.deviceId !== deviceId) return; // the envelope and the payload disagree on the device
    const held = this.#byDevice.get(deviceId);
    if (held && rev <= held.rev) return; // never backwards: a device's revs only rise
    this.#byDevice.delete(deviceId); // re-insert: the most recently written stays
    this.#byDevice.set(deviceId, { rev, prefs: structuredClone(prefs) });
    while (this.#byDevice.size > CONFIG_PREFS_DEVICES_CAP) this.#byDevice.delete(this.#byDevice.keys().next().value as string);
  }

  /**
   * The `auth` result field of ONE device's own connection: its rev and whole object (rev 0 and {} when it has never
   * written). One of the fold's two readers; nothing in the kernel decides anything from it.
   */
  forDevice(deviceId: string): AuthPrefs {
    const cur = this.#byDevice.get(deviceId);
    return cur ? { rev: cur.rev, values: structuredClone(cur.prefs) } : { rev: 0, values: {} };
  }

  /**
   * The launch look hint of ONE device's own launch (spec §11.2 rule 2, G-PRF-05): 'day' or 'night' when that is the
   * device's stored theme, else null (`auto`, nothing stored, a device that fell out of the fold, or anything that is
   * not a device id). The fold's second reader. It returns one of two literals or null and never throws: the stored
   * value is compared, never returned.
   */
  lookHint(deviceId: string): 'day' | 'night' | null {
    try {
      const theme: unknown = this.#byDevice.get(deviceId)?.prefs.theme;
      return theme === 'day' ? 'day' : theme === 'night' ? 'night' : null;
    } catch {
      return null;
    }
  }

  /** request.config.prefs{base, set} from the human (see the header). */
  request(asker: PrefsAsker, payload: unknown): Promise<PrefsWriteResult> {
    if (asker.principalClass !== 'human' || (asker.credential !== 'gui' && asker.credential !== 'device') || !asker.principal) {
      return Promise.reject(new RpcRefusal('FORBIDDEN', 'matrix', `${CONFIG_PREFS_REQUEST} is the human's, on a gui or device connection`));
    }
    const deviceId = asker.deviceId;
    if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId)) {
      return Promise.reject(new RpcRefusal('FORBIDDEN', 'no-device', `${CONFIG_PREFS_REQUEST}: this connection has no device, so it has no preferences to write`));
    }
    const errs = validateConfigPrefsRequest(payload);
    if (errs.length) return Promise.reject(bad('bad-params', `takes {base, set} (${errs.slice(0, 3).join('; ')})`));
    const req = payload as ConfigPrefsRequest;
    const folders = req.set.modelByFolder;
    if (isObj(folders) && !Object.keys(folders).every(folderPathClean)) {
      return Promise.reject(bad('bad-params', 'set.modelByFolder: each folder is an absolute path of plain text (no hidden, control or bidi character)', { field: 'set.modelByFolder' }));
    }
    const principal = asker.principal;
    const run = this.#tail.then(() => this.#write({ connId: asker.connId, principal, deviceId }, req));
    this.#tail = run.catch(() => undefined);
    return run;
  }

  /** The device's write times still inside the hour window, and how long until it may write again (0 = now). */
  #rate(deviceId: string, now: number): { recent: number[]; retryAfterMs: number } {
    const recent = (this.#writes.get(deviceId) ?? []).filter((t) => now - t < CONFIG_PREFS_HOUR_WINDOW_MS);
    const minute = recent.filter((t) => now - t < CONFIG_PREFS_RATE_WINDOW_MS);
    const waitHour = recent.length >= CONFIG_PREFS_WRITES_PER_HOUR ? CONFIG_PREFS_HOUR_WINDOW_MS - (now - recent[recent.length - CONFIG_PREFS_WRITES_PER_HOUR]!) : 0;
    const waitMinute = minute.length >= PREFS_WRITES_PER_MINUTE ? CONFIG_PREFS_RATE_WINDOW_MS - (now - minute[minute.length - PREFS_WRITES_PER_MINUTE]!) : 0;
    return { recent, retryAfterMs: Math.max(waitHour, waitMinute) };
  }

  /** Remember the device's write times; devices with nothing in the window are dropped, then the oldest past the cap. */
  #remember(deviceId: string, recent: number[], now: number): void {
    this.#writes.delete(deviceId);
    this.#writes.set(deviceId, recent);
    if (this.#writes.size <= CONFIG_PREFS_DEVICES_CAP) return;
    for (const [d, times] of this.#writes) if (d !== deviceId && !times.some((t) => now - t < CONFIG_PREFS_HOUR_WINDOW_MS)) this.#writes.delete(d);
    while (this.#writes.size > CONFIG_PREFS_DEVICES_CAP) this.#writes.delete(this.#writes.keys().next().value as string);
  }

  /** One write at a time: the base check, the cap, the rate cap, then the row. */
  async #write(who: { connId: string; principal: string; deviceId: string }, req: ConfigPrefsRequest): Promise<PrefsWriteResult> {
    const cur = this.#byDevice.get(who.deviceId) ?? { rev: 0, prefs: {} as Prefs };
    if (req.base !== cur.rev) throw bad('stale-base', 'base is not the current rev: read the newer preferences first', { field: 'base', rev: cur.rev });
    const next = applyPrefsSet(cur.prefs, req.set);
    const canon = canonicalJson(next);
    if (Buffer.byteLength(canon, 'utf8') > PREFS_MAX_BYTES) throw bad('too-large', `the preferences are at most ${PREFS_MAX_BYTES} bytes`, { field: 'set', maxBytes: PREFS_MAX_BYTES });
    const whole = validatePrefs(next);
    if (whole.length) throw bad('bad-params', whole.slice(0, 3).join('; '));
    if (canon === canonicalJson(cur.prefs)) return { rev: cur.rev, values: structuredClone(cur.prefs), changed: false };
    const now = (this.#o.now ?? Date.now)();
    const { recent, retryAfterMs } = this.#rate(who.deviceId, now);
    if (retryAfterMs > 0) {
      this.#remember(who.deviceId, recent, now);
      throw bad('rate-limited', `at most ${PREFS_WRITES_PER_MINUTE} writes a minute and ${CONFIG_PREFS_WRITES_PER_HOUR} an hour for one device`, { why: 'rate-limited', retryAfterMs });
    }
    const row = { principal: who.principal, deviceId: who.deviceId, connId: who.connId, rev: cur.rev + 1, prefs: next };
    const rowErrs = validateKindPayload(CONFIG_PREFS_KIND, row);
    if (rowErrs.length) throw bad('bad-params', rowErrs.slice(0, 3).join('; '));
    await this.#o.append(CONFIG_PREFS_KIND, { ...row }, { connId: who.connId, deviceId: who.deviceId });
    recent.push(now);
    this.#remember(who.deviceId, recent, now);
    // the daemon's onCommit has folded the row already; a rig without it is folded here (the same row, the same result)
    this.observe({ kind: CONFIG_PREFS_KIND, principal: this.#o.kernelPrincipal, deviceId: who.deviceId, payload: row });
    return { rev: row.rev, values: structuredClone(next), changed: true };
  }
}
