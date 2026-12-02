/**
 * @symbol #outside-text-choice
 * @symbol ^outside-text-choice
 * #outside-text-choice (8.2.4 taint arc C5, arky-plan §2, Luna 824 wording §2, §3, §9, §10): the kernel's fixed words for
 * the outside-text card, its voice lines and the line a held request gets when the human chose a reset. Pure data.
 */
import type { OutsideRewindWhy } from '@a-company/gnomon-contracts';

export type RewindWhy = OutsideRewindWhy;

/** Luna §2: the card's title after the session name (the GUI prefixes `<session name>: `). */
export const OUTSIDE_TEXT_TITLE = 'outside text came in';

/** Luna §2: the card body (two lines). `consequence` is the shared contracts taintConsequence(mode) (Luna 8.2.5 S6). */
export function outsideTextBody(consequence: string): string[] {
  return [`If you continue, this session keeps going under stricter rules for the rest of its life: ${consequence}.`, "Claude's tool requests wait here until you choose."];
}

/** Luna §2 (A2): why the Rewind key is left out, after `Rewind isn't available here: `. */
export const REWIND_WHY_WORDS: Readonly<Record<RewindWhy, string>> = Object.freeze({
  off: "this Claude Code can't start a conversation partway",
  'no-anchor': "Gnomon didn't record where the outside text began",
  'transcript-changed': 'the saved conversation changed after the outside text came in',
});

/** Luna §2: the keys' labels (the GUI draws them; the wire decisions are continue | rewind | checkpoint). */
export const OUTSIDE_TEXT_KEYS = Object.freeze({ continue: 'Continue', rewind: 'Rewind to before it came in', checkpoint: 'Restart from a checkpoint', group: 'or start again without it:' });

/** Luna §10 (A5): the line Claude sees on a held request denied because the human chose a reset. */
export const HELD_RESET_LINE = "Not run: the human chose to restart this session without the outside text. Don't retry; Gnomon stops this session once the new one starts.";
/** Luna A5: the kernel reason on that deny (session.inject{why}; contracts OUTSIDE_HELD_REASONS). */
export const HELD_RESET_WHY = 'held-reset';

/** Luna §9: what voice says once when the card is raised (never for an up-front line). */
export function outsideTextAnnounce(sessionName: string, prefix: string, cardNumber: number | string): string {
  return `${sessionName} read outside text. Say “${prefix} approve card ${cardNumber}” to continue. To rewind or restart, use the screen.`;
}
/** Luna §9: spoken after a voice Continue. */
export function outsideTextVoiceContinued(sessionName: string): string {
  return `Continued ${sessionName}. The stricter rules stay for this session.`;
}
/** Luna §9: spoken when voice tries a reset (the broker refuses it FORBIDDEN voice-hand-only; the card stays). */
export const OUTSIDE_TEXT_VOICE_REFUSED = 'Rewind and restart need your hand on the screen.';
