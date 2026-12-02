/**
 * Luna 8.2.5 S6: the taint consequence follows the run mode, one function for the kernel and the GUI.
 */
import { describe, expect, it } from 'vitest';
import { RUN_MODES, TAINT_CONSEQUENCE_BASE, taintConsequence, type RunMode } from '../src/index.js';

describe('taintConsequence (Luna S6)', () => {
  it('S6a manual', () => {
    expect(taintConsequence('manual')).toBe('Always takes Touch ID or your password');
    expect(TAINT_CONSEQUENCE_BASE).toBe('Always takes Touch ID or your password');
  });
  it('S6b ask and auto-edits', () => {
    for (const m of ['ask', 'auto-edits'] as const) expect(taintConsequence(m)).toBe('Always takes Touch ID or your password, and reads outside this folder ask first');
  });
  it('S6c auto-work (paused auto-work is still run mode auto-work)', () => {
    expect(taintConsequence('auto-work')).toBe('Always takes Touch ID or your password, and contained checks and reads outside this folder ask first');
  });
  it('covers every run mode, no full stop, and an unknown mode reads as manual', () => {
    for (const m of RUN_MODES) expect(taintConsequence(m).startsWith(TAINT_CONSEQUENCE_BASE) && !taintConsequence(m).endsWith('.')).toBe(true);
    expect(taintConsequence('auto-work-2' as RunMode)).toBe(TAINT_CONSEQUENCE_BASE);
    expect(taintConsequence(undefined as unknown as RunMode)).toBe(TAINT_CONSEQUENCE_BASE);
  });
});
