/**
 * The page of checkpoint-review-browser.test.ts: the fixture preview's real app, plus `ckOpen(long)`, which mounts the
 * real checkpoint review over the conversation with a made-up answer (no fixture opens it). DEV ONLY, never embedded.
 */
import '../src/preview/main.js';
import { mountCheckpointReview } from '../src/ui/checkpoint-review.js';

const at = '2026-12-22T21:53:00.000Z';
const marked = (text: string) => ({ text, spans: [], stripped: [] });
const answer = (long: boolean): Record<string, unknown> => {
  const lines = Array.from({ length: 2_000 }, (_, i) => `line ${i}: total 104.${i % 100} expected 104.${(i + 1) % 100}, tax rounded on the sum, not per line`);
  const texts = ['Fix the one-cent rounding in the billing total.', 'Round per line item, not on the sum. Keep the tests green.', long ? ['Here is the whole log I mentioned.', ...lines, 'THE END'].join('\n') : 'And the invoice footer too.'];
  return {
    hsid: 'h', phase: 'ready', startedAt: at, waitMs: 180_000,
    facts: {
      messages: texts.map((text) => ({ at, text, voice: 'typed' })), dropped: [],
      files: [{ path: marked('src/billing/charge.ts'), added: 12, removed: 3, untracked: false, mark: 'before' }, { path: marked('src/billing/retry.ts'), added: 4, removed: 1, untracked: false, mark: 'after' }], filesMore: 0,
      todos: [{ content: marked('Round per line item'), status: 'in_progress', afterOutside: false }], todosMore: 0, paradigmTaskIds: [marked('T-2026-12-20-001')], steering: [], steeringMore: 0, flagged: 0,
    },
    diffs: {}, base: '', draft: { goal: 'Fix the one-cent rounding error.', done: 'Rounding moved to the line item.', state: 'Two tests fail.', next: 'Fix the footer.', open_questions: '' }, notes: null, noteSpans: {},
    include: ['messages', 'files', 'tasks'], seed: `<checkpoint source="earlier session, reviewed by you">\n<your-messages>\n${texts.join('\n')}\n</your-messages>\n</checkpoint>`, seedHash: `sha256:${'b'.repeat(64)}`, flagged: 0,
  };
};
Object.assign(globalThis, {
  ckOpen: (long: boolean) =>
    mountCheckpointReview({ doc: document, host: document.getElementById('pane-transcript')!, call: async () => answer(long), backByCard: async () => true, started: () => {}, say: () => {}, now: () => Date.now() }).open('h', 'Totals are off', { name: 'billing', hue: 3 }),
});
