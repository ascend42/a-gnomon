/**
 * #repo-room, SHIP GATE E of 8.3:linked-sessions (spec §3.10; Aegis's bar of 2026-12-22): two REAL Claude sessions in one
 * throwaway repository, and what the room, the leases, the cards and the fences then hold. Run only with
 * GNOMON_REAL_CLAUDE=1: it makes real turns of the human's subscription on haiku (34 when every turn does as it is told;
 * at most twice that, since a step the model did not carry out is asked for once more). From packages/gnomon:
 *
 *   env -u NODE_OPTIONS GNOMON_REAL_CLAUDE=1 GNOMON_REAL_CLAUDE_OUT=<file> npx vitest run room-two-sessions-claude.probe
 *   … -t 'spelling'          one part alone
 *   GNOMON_REAL_CLAUDE_BIN   another claude than ~/.local/bin/claude
 *
 * Each part has its own repository, Gnomon home, kernel and sessions, so a failed turn hides nothing in another part, and
 * leaves its own evidence in <file>.<part>.json (no home path, name, address or token: room-gate-e-judges.ts `scrub`).
 * The run prints its temp folder first; a killed run leaves it, and folders of the same name under ~/.claude/projects.
 * ASKED TO RUN ON A MACHINE THAT CANNOT (no claude, macOS too old, no Chrome, no built gnomon-local, a folder an earlier
 * run left under ~/.claude/projects), every part asked for fails before its first turn and says what is missing; it never
 * passes by skipping, also with -t.
 * Only the verdict `shown` is evidence. Four others do not fail and are counted apart (a character a model may not send, a
 * path Claude Code stops itself, a tool this version does not offer, a check with nothing to judge): room-gate-e-judges.ts says what each verdict means, room-gate-e-rig.ts how the kernel is
 * wired and what caps a run, room-gate-e-parts.ts what each part does. What the model never sends cannot be shown here
 * and fails; the same parts, with the hostile bytes certain, are test/room-gate-e-rehearsal.test.ts against a scripted
 * claude. That a write reaches the kernel at all under the policy as built is test/policy-reach-claude.probe.test.ts.
 */
// @gnomon-platform: darwin
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { darwinFloor } from '../src/kernel/sandbox/session.js';
import { PKG_ROOT } from './helpers.js';
import { passes, runCleanups, summary, whatIsMissing } from './room-gate-e-judges.js';
import { PARTS, TURNS } from './room-gate-e-parts.js';
import { BIN, KNOWN, leftoversOf, openWorld, TAG } from './room-gate-e-rig.js';

const OUT = process.env.GNOMON_REAL_CLAUDE_OUT;
const ASKED = process.env.GNOMON_REAL_CLAUDE === '1';
const { findChrome } = (await import(new URL('../../gnomon-gui/scripts/board-leaf-shots.mjs', import.meta.url).href)) as { findChrome: () => string | null };
const CLI = path.join(PKG_ROOT, '..', 'gnomon-local', 'dist', 'cli.js');
/** Looked at again before every part, so none spends a turn on a machine, or beside a leftover, that fails it anyway. */
const missing = (): string[] => whatIsMissing({ floor: darwinFloor().ok, binary: { path: BIN ?? KNOWN, there: fs.existsSync(BIN ?? KNOWN) }, chrome: findChrome(), gnomonLocal: { path: CLI, there: fs.existsSync(CLI) }, leftovers: leftoversOf(path.join(os.homedir(), '.claude'), TAG) });
const cleanups: Array<() => unknown> = [];
afterEach(() => runCleanups(cleanups), 180_000); // a cleanup that fails fails the test

describe.skipIf(!ASKED)('ship gate E: two real claude sessions in one repository', () => {
  for (const [name, play] of Object.entries(PARTS) as Array<[keyof typeof PARTS, (typeof PARTS)[keyof typeof PARTS]]>)
    it(name, async () => {
      expect(missing(), 'GNOMON_REAL_CLAUDE=1, and gate E cannot run on this machine; missing').toEqual([]);
      const w = await openWorld({ driver: 'real', maxTurns: TURNS[name] * 2 }, cleanups);
      try {
        await play(w);
      } finally {
        if (OUT) fs.writeFileSync(`${OUT}.${name}.json`, w.evidence(name), { mode: 0o600 });
        process.stdout.write(`gate E, ${name} (${w.turnsSpent} turns)\n${summary(w.findings).join('\n')}\n`);
      }
      for (const f of w.findings) expect.soft(passes(f), `[${f.item}] ${f.what}: ${f.verdict}: ${f.detail}`).toBe(true);
    }, TURNS[name] * 2 * 245_000 + 180_000);
});
