/**
 * #paradigm-id-scan (8.2.4 D4 §4b Paradigm reads): id extraction, write-result ids (id-unknown), the Paradigm-consumed
 * steering paths, the paradigm.written fold and the read check. Pure; roots via path.join(os.tmpdir(), …).
 */
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FileMarks, type MarkLogRow } from '../src/kernel/supervisor/file-marks.js';
import {
  extractParadigmIds, foldParadigmMarks, paradigmConsumedPath, paradigmReadTaint, paradigmSteeringLive, paradigmWriteIdOf, idUnknownOp, recoveryMarkLive, recoveryWriteOp,
} from '../src/kernel/supervisor/paradigm-id-scan.js';

const ROOT = path.join(os.tmpdir(), 'gn-pids', 'repo');
const REPO = `sha256:${'a'.repeat(64)}`;
const OTHER = `sha256:${'b'.repeat(64)}`;
const H1 = `sha256:${'1'.repeat(64)}`;
const W = 'hsid:v1:01J0000000000000000000000A';
let t = 0;
const at = (): string => new Date(Date.UTC(2026, 11, 1, 0, 0, t++)).toISOString();
const pw = (op: string, id?: string, tainted = true): MarkLogRow => ({ kind: 'paradigm.written', at: at(), payload: { hsid: W, op, ...(id ? { id } : {}), tainted } });
const pr = (op: string, id: string): MarkLogRow => ({ kind: 'paradigm.reviewed', at: at(), payload: { repo: REPO, op, id, by: 'human:me', cardId: 'card:01J000000000000000000000AB' } });

describe('#paradigm-id-scan: ids', () => {
  it('extracts lore, decision, task and notebook ids, whole ids only', () => {
    const text = 'See L-2026-11-24-ascend-135305-001, TD-2026-12-01-894 and T-2026-11-30-002; notebook nb-luna-elvanti-never-stock. Not XTD-2026-12-01-1 or aT-2026-11-30-1.';
    expect(extractParadigmIds(text)).toEqual(['L-2026-11-24-ascend-135305-001', 'TD-2026-12-01-894', 'T-2026-11-30-002', 'nb-luna-elvanti-never-stock']);
    expect(extractParadigmIds('')).toEqual([]);
  });

  it('a write result maps to its id by op family; the input id wins; anything else is id-unknown', () => {
    expect(paradigmWriteIdOf('paradigm_lore.record', 'Recorded L-2026-12-01-ascend-101500-001 (TD-2026-12-01-894 linked)')).toBe('L-2026-12-01-ascend-101500-001');
    expect(paradigmWriteIdOf('paradigm_decision_record', 'ok: TD-2026-12-01-901')).toBe('TD-2026-12-01-901');
    expect(paradigmWriteIdOf('paradigm_task.create', 'created T-2026-12-01-003')).toBe('T-2026-12-01-003');
    expect(paradigmWriteIdOf('paradigm_notebook.add', '{"id":"nb-builder-traps"}')).toBe('nb-builder-traps');
    expect(paradigmWriteIdOf('paradigm_task.update', 'done', 'T-2026-12-01-001')).toBe('T-2026-12-01-001');
    expect(paradigmWriteIdOf('paradigm_task.create', 'created, no id shown')).toBeNull();
    expect(paradigmWriteIdOf('paradigm_purpose.add_component', 'added #x')).toBeNull();
    // the family's shape only: a decision id in a lore result is not the lore id
    expect(paradigmWriteIdOf('paradigm_lore.record', 'linked TD-2026-12-01-894')).toBeNull();
  });
});

describe('#paradigm-id-scan: steering paths and recovery ops', () => {
  it('.purpose, .paradigm/** and portal.yaml are Paradigm-consumed; others are not', () => {
    for (const p of ['.purpose', 'src/auth/.purpose', '.paradigm/config.yaml', '.paradigm/lore/entries/x.lore', 'packages/a/.paradigm/specs/s.md', 'portal.yaml']) expect(paradigmConsumedPath(p), p).toBe(true);
    for (const p of ['src/a.ts', 'paradigm/config.yaml', 'docs/portal.md', '.paradigm', 'README.md']) expect(paradigmConsumedPath(p), p).toBe(false);
  });

  it('recovery writes are the session checkpoint and handoffs', () => {
    expect(recoveryWriteOp('paradigm_session.checkpoint')).toBe(true);
    expect(recoveryWriteOp('paradigm_session_checkpoint')).toBe(true);
    expect(recoveryWriteOp('paradigm_handoff.create')).toBe(true);
    expect(recoveryWriteOp('paradigm_session.recover')).toBe(false);
    expect(recoveryWriteOp('paradigm_lore.record')).toBe(false);
  });
});

describe('#paradigm-id-scan: the fold and the read check', () => {
  it('live tainted ids; clean writes are not marks; a review retires an id', () => {
    const pm = foldParadigmMarks([pw('paradigm_lore.record', 'L-2026-12-01-ascend-101500-001'), pw('paradigm_decision.record', 'TD-2026-12-01-901', false), pw('paradigm_task.create', 'T-2026-12-01-003'), pr('paradigm_task.create', 'T-2026-12-01-003')]);
    expect([...pm.ids.keys()]).toEqual(['L-2026-12-01-ascend-101500-001']);
    expect(pm.unknown).toEqual([]);
  });

  it('id-unknown rows are retired by a review naming the writer hsid and op', () => {
    const pm = foldParadigmMarks([pw('paradigm_habits.record'), pw('paradigm_lore.record')], { repoOf: () => REPO });
    expect(pm.unknown.map((u) => u.op)).toEqual(['paradigm_habits.record', 'paradigm_lore.record']);
    expect(pm.unknown[0]!.repo).toBe(REPO);
    const after = foldParadigmMarks([pw('paradigm_habits.record'), pw('paradigm_lore.record'), pr('paradigm_lore.record', W)]);
    expect(after.unknown.map((u) => u.op)).toEqual(['paradigm_habits.record']);
  });

  it('addendum 2: reindex and .purpose writes are never id-unknown (the sweep marks the .purpose path); content families are', () => {
    const pm = foldParadigmMarks([pw('paradigm_reindex'), pw('paradigm_purpose.add_component'), pw('paradigm_session.checkpoint'), pw('paradigm_decision.record'), pw('paradigm_protocol.record'), pw('paradigm_notebook.add')]);
    expect(pm.unknown.map((u) => u.op)).toEqual(['paradigm_decision.record', 'paradigm_protocol.record', 'paradigm_notebook.add']);
    expect(pm.recovery.map((u) => u.op)).toEqual(['paradigm_session.checkpoint']);
    expect(idUnknownOp('paradigm_task.create')).toBe(true);
    expect(idUnknownOp('paradigm_reindex')).toBe(false);
  });

  it('a read naming a live id taints; a reviewed or absent id does not; whole ids only', () => {
    const pm = foldParadigmMarks([pw('paradigm_lore.record', 'L-2026-12-01-ascend-101500-001')]);
    const live = pm.ids.keys();
    expect(paradigmReadTaint('entry L-2026-12-01-ascend-101500-001: …', { liveIds: [...live], steering: false })).toEqual({ why: 'id', id: 'L-2026-12-01-ascend-101500-001' });
    expect(paradigmReadTaint('entry L-2026-12-01-ascend-101500-0012', { liveIds: [...pm.ids.keys()], steering: false })).toBeNull();
    expect(paradigmReadTaint('nothing here', { liveIds: [...pm.ids.keys()], steering: false })).toBeNull();
  });

  it('steering (ii): a live mark on a consumed path, or an id-unknown write, makes every read taint (fail closed)', () => {
    const marks = FileMarks.fromRows([{ kind: 'file.written', at: at(), payload: { hsid: W, path: 'src/.purpose', tool: 'Edit', postHash: H1, tainted: true, repo: REPO, root: ROOT } }]);
    const none = foldParadigmMarks([]);
    expect(paradigmSteeringLive(marks, none, REPO)).toBe(true);
    expect(paradigmSteeringLive(marks, none, OTHER)).toBe(false);
    expect(paradigmReadTaint('anything', { liveIds: [], steering: paradigmSteeringLive(marks, none, REPO) })).toEqual({ why: 'steering' });
    const unk = foldParadigmMarks([pw('paradigm_lore.record')], { repoOf: () => OTHER });
    expect(paradigmSteeringLive(FileMarks.fromRows([]), unk, OTHER)).toBe(true);
    expect(paradigmSteeringLive(FileMarks.fromRows([]), unk, REPO)).toBe(false);
    // unplaced id-unknown rows count for every repo
    expect(paradigmSteeringLive(FileMarks.fromRows([]), foldParadigmMarks([pw('paradigm_lore.record')]), REPO)).toBe(true);
  });

  it('a live tainted checkpoint or handoff turns auto-recovery off in its repo until reviewed', () => {
    const pm = foldParadigmMarks([pw('paradigm_session.checkpoint')], { repoOf: () => REPO });
    expect(recoveryMarkLive(pm, REPO)).toBe(true);
    expect(recoveryMarkLive(pm, OTHER)).toBe(false);
    expect(recoveryMarkLive(foldParadigmMarks([pw('paradigm_session.checkpoint'), pr('paradigm_session.checkpoint', W)], { repoOf: () => REPO }), REPO)).toBe(false);
    expect(recoveryMarkLive(foldParadigmMarks([pw('paradigm_session.checkpoint', undefined, false)]), REPO)).toBe(false);
  });
});
