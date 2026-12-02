/**
 * The taint consequence (Luna 8.2.5 S6): the stricter rules outside text brings to a session, worded for the run mode.
 * One pure function for the kernel and the GUI, so the card body, the key and chip titles, the sheet row, the up-front
 * line and the transcript note can't drift apart.
 *
 *   S6a manual                   Always takes Touch ID or your password
 *   S6b ask, auto-edits          … , and reads outside this folder ask first
 *   S6c auto-work (also paused)  … , and contained checks and reads outside this folder ask first
 *
 * Paused auto-work is still run mode auto-work (the suspension is auto-work.suspended), so it takes S6c. The local
 * causes' wording (tool output, skill text: S6d) is not run-mode-dependent and stays with the GUI.
 *
 * NOT an input to clientApiId: words, not schemas.
 */
import { failSafeRunMode, type RunMode } from './card.js';

/** S6a: the part every run mode shares. */
export const TAINT_CONSEQUENCE_BASE = 'Always takes Touch ID or your password' as const;

/**
 * The consequence for a run mode, no full stop. An unknown mode reads as manual (failSafeRunMode), the same reading the
 * client gives the mode itself.
 */
export function taintConsequence(mode: RunMode): string {
  const m = failSafeRunMode(mode);
  if (m === 'manual') return TAINT_CONSEQUENCE_BASE;
  if (m === 'auto-work') return `${TAINT_CONSEQUENCE_BASE}, and contained checks and reads outside this folder ask first`;
  return `${TAINT_CONSEQUENCE_BASE}, and reads outside this folder ask first`;
}
