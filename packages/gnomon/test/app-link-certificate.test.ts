/**
 * #app-link-certificate (step 3, Aegis rule 8 and wiring rule 5): renewal at 6 hours left, at most one try per 30
 * minutes, a check after sleep, no use past the certificate's own end, and a link that still works after 25 hours.
 * A fake clock and a manual scheduler drive every case; no timer of the real clock runs.
 */
import { describe, expect, it } from 'vitest';
import { canonicalJson } from '@a-company/gnomon-contracts';
import {
  APP_CERT_CHECK_MS,
  APP_CERT_RENEW_LEFT_MS,
  APP_CERT_TRY_GAP_MS,
  AppCertificate,
  type AppCertificateGrant,
} from '../src/kernel/apps/certificate.js';
import type { AppServerIdentity } from '../src/kernel/apps/channel.js';
import { KERNEL_CERT_DOMAIN, KERNEL_CERT_SCHEMA, type KernelCertRecord } from '../src/kernel/identity/kernel-custody.js';

const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2027-01-01T00:00:00.000Z');
/** A certificate lasts 24 hours from its issue, as the helper issues it. */
const LIFE_MS = 24 * HOUR;

/** A record whose signed bytes end at `expiresAtMs` (the parser reads only the message). */
function recordEnding(expiresAtMs: number): KernelCertRecord {
  const row = {
    schemaVersion: KERNEL_CERT_SCHEMA,
    kernelKeyId: 'sha256:kernel',
    pub: 'pub',
    logId: 'log:test',
    boot: 'boot',
    callerCdhash: 'c'.repeat(40),
    startedAt: new Date(T0).toISOString(),
    issuedAt: new Date(expiresAtMs - LIFE_MS).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    pid: 1,
    pidVersion: 1,
  };
  const msg = Buffer.concat([Buffer.from(KERNEL_CERT_DOMAIN, 'utf8'), Buffer.from(canonicalJson(row), 'utf8')]);
  return { cert: msg.toString('base64'), sig: 'c2ln', certKey: 'a2V5', certKeyId: 'sha256:key' };
}

const IDENTITY = { publicKey: 'pem', server: { cert: 'c', sig: 's', certKey: 'k' }, sign: () => new Uint8Array(0) } as unknown as AppServerIdentity;

/** Let pending continuations run (a renewal resolves in a microtask). */
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

/** A manual clock and scheduler: timers run only when `advance` passes their time. */
function rig(opts: { failTries?: boolean; failAfterFirst?: boolean; certs?: number[] } = {}) {
  let now = T0;
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
  const tries: number[] = [];
  let issued = 0;
  const certs = opts.certs ?? [];
  const cert = new AppCertificate({
    now: () => now,
    schedule: (fn, ms) => {
      const t = { at: now + ms, fn, live: true };
      timers.push(t);
      return { cancel: () => (t.live = false) };
    },
    fetch: () => {
      tries.push(now);
      if (opts.failTries) return null;
      if (opts.failAfterFirst && issued >= 1) return null;
      const endMs = certs[issued] ?? now + LIFE_MS;
      issued += 1;
      const grant: AppCertificateGrant = { record: recordEnding(endMs), identity: IDENTITY };
      return grant;
    },
  });
  return {
    cert,
    tries,
    get now() {
      return now;
    },
    /** Run timers in time order up to `ms` from now, then stop at that instant. */
    async advance(ms: number): Promise<void> {
      const end = now + ms;
      await flush();
      for (;;) {
        const due = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        now = Math.max(now, due.at);
        due.live = false;
        due.fn();
        await flush();
      }
      now = end;
    },
    /** Jump the clock with no timer run: a sleep. */
    jump(ms: number): void {
      now += ms;
    },
  };
}

describe('#app-link-certificate: renewal', () => {
  it('holds the first certificate it is given and answers it while valid', async () => {
    const r = rig();
    r.cert.start();
    await flush();
    expect(r.cert.identity()).not.toBeNull();
    expect(r.cert.expiresAtMs()).toBe(T0 + LIFE_MS);
  });

  it('does not renew while more than 6 hours are left', async () => {
    const r = rig();
    r.cert.start();
    await r.advance(HOUR * 17); // 7 hours left at 17h
    expect(r.tries.length).toBe(1);
  });

  it('renews once fewer than 6 hours are left', async () => {
    const r = rig();
    r.cert.start();
    await r.advance(HOUR * 18 + APP_CERT_CHECK_MS);
    expect(r.tries.length).toBe(2);
    expect(r.cert.expiresAtMs()).toBe(r.tries[1]! + LIFE_MS);
  });

  it('makes at most one try per 30 minutes while the helper refuses', async () => {
    const r = rig({ failAfterFirst: true });
    r.cert.start();
    await r.advance(HOUR * 20);
    const gaps = r.tries.slice(1).map((t, i) => t - r.tries[i]!);
    expect(gaps.length).toBeGreaterThan(3);
    expect(r.cert.identity()).not.toBeNull();
    for (const g of gaps) expect(g).toBeGreaterThanOrEqual(APP_CERT_TRY_GAP_MS);
  });

  it('an expired certificate is tried again every check (a minute), not every 30 minutes: the try gap is chosen by what is left (Kernel 3)', async () => {
    const r = rig({ failAfterFirst: true });
    r.cert.start();
    await r.advance(LIFE_MS + 2 * HOUR);
    const afterEnd = r.tries.filter((t) => t >= T0 + LIFE_MS);
    expect(afterEnd.length).toBeGreaterThan(10);
    for (let i = 1; i < afterEnd.length; i += 1) expect(afterEnd[i]! - afterEnd[i - 1]!).toBeLessThanOrEqual(APP_CERT_CHECK_MS);
  });

  it('answers nothing once its own end has passed', async () => {
    const r = rig({ failAfterFirst: true });
    r.cert.start();
    await r.advance(LIFE_MS - HOUR);
    expect(r.cert.identity()).not.toBeNull();
    await r.advance(2 * HOUR);
    expect(r.cert.identity()).toBeNull();
  });

  it('checks again at once after a sleep that leaves less than the renewal window', async () => {
    const r = rig();
    r.cert.start();
    await r.advance(HOUR); // a normal check cadence
    // a sleep: 20 hours pass with no timer; the certificate is then near its end
    r.jump(20 * HOUR);
    const before = r.tries.length;
    await r.cert.check();
    expect(r.tries.length).toBe(before + 1);
  });

  it('keeps working past 25 hours with a fake clock (the link must not stop at the first certificate end)', async () => {
    const r = rig();
    r.cert.start();
    let answered = 0;
    for (let h = 0; h <= 25; h += 1) {
      await r.advance(HOUR);
      if (r.cert.identity() !== null) answered += 1;
    }
    expect(answered).toBe(26);
    // the first certificate is renewed at 18 hours (six left); the second lasts past 25 hours
    expect(r.tries).toEqual([T0, T0 + 18 * HOUR + APP_CERT_CHECK_MS]);
  });

  it('ignores a certificate whose signed end is not in the future', async () => {
    let now = T0;
    const cert = new AppCertificate({
      now: () => now,
      schedule: () => ({ cancel: () => undefined }),
      fetch: () => ({ record: recordEnding(now - 1), identity: IDENTITY }),
    });
    cert.start();
    await flush();
    expect(cert.identity()).toBeNull();
    now += 1;
  });
});

describe('#app-link-certificate: a clock set back is due (review 4)', () => {
  it('a renewal try is not held back for the length of a backwards step', async () => {
    const r = rig({ failTries: true });
    r.cert.start();
    await flush();
    expect(r.tries).toHaveLength(1);
    r.jump(-60 * 60 * 1000); // the clock goes back an hour: the try gap is not measured from the future
    await r.cert.check();
    expect(r.tries.length).toBeGreaterThanOrEqual(2);
  });
});

describe('#app-link-certificate: the first try and a sleep (review 8)', () => {
  it('when no certificate is held yet, a failed first try is tried again within a minute, not after the renewal gap', async () => {
    const r = rig({ failTries: true });
    r.cert.start();
    await flush();
    expect(r.tries).toHaveLength(1);
    await r.advance(90 * 1000);
    expect(r.tries.length).toBeGreaterThanOrEqual(2);
  });

  it('a gap between checks (a sleep) does not renew a certificate that has plenty of time left', async () => {
    const r = rig();
    r.cert.start();
    await flush();
    expect(r.tries).toHaveLength(1);
    r.jump(40 * 60 * 1000); // the Mac slept forty minutes (past the try gap): a day of validity is still left
    await r.cert.check();
    expect(r.tries).toHaveLength(1);
  });
});
