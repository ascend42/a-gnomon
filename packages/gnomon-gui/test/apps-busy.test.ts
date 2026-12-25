/**
 * #gui-connected-apps: status.apps.busy (attempts, when the hello cap refuses too many connection attempts). The page reads
 * it only through validateAppsBusy: an absent field and a value the validator refuses both read as no busy line.
 */
import { describe, expect, it } from 'vitest';
import { appsStatusOf } from '../src/core/apps.js';

const apps = (busy?: unknown) => ({ apps: { available: true, pairing: null, apps: [], settings: [], ...(busy === undefined ? {} : { busy }) } });

describe('status.apps.busy', () => {
  it('attempts is read; an absent field and a refused value are not', () => {
    expect(appsStatusOf(apps('attempts'))?.busy).toBe('attempts');
    expect(appsStatusOf(apps())?.busy).toBeNull();
    expect(appsStatusOf(apps('bogus'))?.busy).toBeNull();
  });
});
