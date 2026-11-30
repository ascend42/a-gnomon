import { describe, expect, it } from 'vitest';
import { parseShard, shardTakes } from './browser-shard.js';

// #gui-board test harness (T-2026-11-30-003): the shard split must cover every test exactly once
describe('GNOMON_BROWSER_SHARD', () => {
  it('parses i/n and refuses anything else', () => {
    expect(parseShard(undefined)).toBeNull();
    expect(parseShard('')).toBeNull();
    expect(parseShard('2/3')).toEqual({ i: 2, n: 3 });
    for (const bad of ['0/2', '3/2', '1', 'a/b', '1/0']) expect(() => parseShard(bad)).toThrow();
  });
  it('the shards of a file are disjoint and together take every test', () => {
    for (const n of [1, 2, 3, 4]) {
      for (let k = 0; k < 60; k++) expect(Array.from({ length: n }, (_, i) => shardTakes(k, { i: i + 1, n })).filter(Boolean)).toHaveLength(1);
    }
    expect(Array.from({ length: 10 }, (_, k) => shardTakes(k, null)).every(Boolean)).toBe(true);
  });
});
