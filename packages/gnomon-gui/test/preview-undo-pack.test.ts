/**
 * #gui-preview T-2026-11-27-010 L-1: the preview stand-in of the mod's `undoCore` packs an undo as the mod does. A
 * mark that fits a row ALONE but not in the call's bytes left stops the call with `more`; only a mark that fits no
 * row even alone is refused (skipped.refused). Before, the stand-in counted the first kind as refused too.
 *
 * With the shipped bounds (4 rows of at most 16 KiB inside 64 KiB a call) the bytes left always hold one more row,
 * so the call's byte budget is lowered here (the model module is mocked with a smaller CALL_BYTES).
 */
import { describe, expect, it, vi } from 'vitest';
import { DIM_KINDS } from '@a-company/gnomon-contracts';
import type { DimRow } from '@a-company/gnomon-contracts';

const bound = vi.hoisted(() => ({ callBytes: null as number | null }));
vi.mock('../../gnomon-mods/dimension/model.mjs', async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...real };
  Object.defineProperty(out, 'CALL_BYTES', { get: () => bound.callBytes ?? real.CALL_BYTES, enumerable: true });
  return out;
});

const { PreviewDimMod, PREVIEW_DIM_REPO } = await import('../src/preview/dim-mod.js');

const DIM = 'dim:01JD1PACK00000000000000001';
const HSID = 'hsid-pack';
const HUMAN = { principal: 'p:01jaqk7v/matt', surface: 'gui' };
const ULID = (n: number): string => `01JD1PACKN${String(n).padStart(16, '0')}`;
const TEXT = 'lorem ipsum dolor sit amet '.repeat(36).slice(0, 960);
const add = (n: number) => ({ type: 'add', node: { id: ULID(n), kind: 'text', x: n * 10, y: 0, z: `Z${n}`, w: 200, text: TEXT } });
const rows = (): DimRow[] => [
  { seq: 1, kind: DIM_KINDS.start, payload: { v: 1, dim: DIM, title: 'Pack', attached: [HSID], opened: 'command', relayedFor: HUMAN } },
  { seq: 2, kind: DIM_KINDS.op, payload: { v: 1, dim: DIM, ops: [add(1), add(2), add(3)], act: ULID(900), relayedFor: HUMAN } },
  { seq: 3, kind: DIM_KINDS.op, payload: { v: 1, dim: DIM, ops: [1, 2, 3].map((n) => ({ type: 'delete', id: ULID(n) })), act: ULID(901), relayedFor: HUMAN } },
] as DimRow[];

function undo(callBytes: number | null): { answer: Record<string, unknown>; written: Array<Record<string, unknown>> } {
  bound.callBytes = callBytes;
  const mod = new PreviewDimMod();
  mod.seed(rows());
  const written: Array<Record<string, unknown>> = [];
  let seq = 3;
  const answer = mod.run('dim.undo', { dim: DIM, hsid: HSID, repo: PREVIEW_DIM_REPO, of: { principal: HUMAN.principal, act: ULID(901) } }, { ...HUMAN, gesture: 'g' }, (_kind, payload) => (written.push(payload), ++seq));
  return { answer, written };
}

describe('#gui-preview the stand-in undo packs as the mod does (T-2026-11-27-010 L-1)', () => {
  it('a mark that fits a row alone but not the bytes left stops with more; nothing is refused', () => {
    const whole = undo(null);
    expect(whole.answer, JSON.stringify(whole.answer)).toMatchObject({ ok: true, applied: 3 });
    expect(whole.written).toHaveLength(1);
    // one re-add's share of the row, and the bound that holds one mark's row but not two
    const one = Buffer.byteLength(JSON.stringify(add(1)));
    const all = Buffer.byteLength(JSON.stringify(whole.written[0]));
    const callBytes = Math.round(all - 1.5 * one);
    const r = undo(callBytes);
    expect(r.answer, JSON.stringify(r.answer)).toMatchObject({ ok: true, applied: 1, more: true, skipped: { refused: 0 } });
    expect(r.written).toHaveLength(1);
    expect((r.written[0]!.ops as unknown[]).length).toBe(1);
  });
});
