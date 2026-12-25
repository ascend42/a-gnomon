/**
 * @symbol #app-socket
 *
 * #app-link step 3, Aegis L3 (apps/requirement-watch.ts): an app whose requirement check fails is answered retry and not
 * recorded, except when the same app fails again more than a few minutes after its first failure: then the row is written
 * once, so a stolen key that keeps being used is seen by the person.
 */
import { describe, expect, it } from 'vitest';
import { REQUIREMENT_RECORD_AFTER_MS, RequirementWatch } from '../src/kernel/apps/requirement-watch.js';

describe('#app-socket requirement-failed repeats (Aegis L3)', () => {
  it('the first failure of an app is not recorded', () => {
    let t = 0;
    const w = new RequirementWatch(() => t);
    expect(w.failed('app:01HZZZZZZZZZZZZZZZZZZZZZA1')).toBe(false);
  });

  it('a repeat within a few minutes is still not recorded (an update takes that long)', () => {
    let t = 1_000;
    const w = new RequirementWatch(() => t);
    w.failed('app:01HZZZZZZZZZZZZZZZZZZZZZA1');
    t += REQUIREMENT_RECORD_AFTER_MS - 1;
    expect(w.failed('app:01HZZZZZZZZZZZZZZZZZZZZZA1')).toBe(false);
  });

  it('a repeat more than a few minutes after the first is recorded', () => {
    let t = 1_000;
    const w = new RequirementWatch(() => t);
    w.failed('app:01HZZZZZZZZZZZZZZZZZZZZZA1');
    t += REQUIREMENT_RECORD_AFTER_MS;
    expect(w.failed('app:01HZZZZZZZZZZZZZZZZZZZZZA1')).toBe(true);
  });

  it('each app counts on its own', () => {
    let t = 0;
    const w = new RequirementWatch(() => t);
    w.failed('app:01HZZZZZZZZZZZZZZZZZZZZZA1');
    t += REQUIREMENT_RECORD_AFTER_MS * 2;
    expect(w.failed('app:01HZZZZZZZZZZZZZZZZZZZZZA2')).toBe(false);
  });

  it('a clock set back counts as due, like the other gaps', () => {
    let t = 10 * REQUIREMENT_RECORD_AFTER_MS;
    const w = new RequirementWatch(() => t);
    w.failed('app:01HZZZZZZZZZZZZZZZZZZZZZA1');
    t -= 60_000;
    expect(w.failed('app:01HZZZZZZZZZZZZZZZZZZZZZA1')).toBe(true);
  });

  it('a sign-in forgets the first failure: the next failure is a first one again, however long after (Aegis N1)', () => {
    let t = 1_000;
    const w = new RequirementWatch(() => t);
    w.failed('app:01HZZZZZZZZZZZZZZZZZZZZZA1');
    w.forget('app:01HZZZZZZZZZZZZZZZZZZZZZA1');
    t += 3 * 24 * 60 * 60 * 1000;
    expect(w.failed('app:01HZZZZZZZZZZZZZZZZZZZZZA1')).toBe(false);
    t += REQUIREMENT_RECORD_AFTER_MS;
    expect(w.failed('app:01HZZZZZZZZZZZZZZZZZZZZZA1')).toBe(true);
  });
});
