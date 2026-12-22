/**
 * #intake-sources (taint arc C3 wiring and C4, spec §3.4.2): the pure halves — source naming, the staged and
 * first-party skill exemptions, the C4 write targets and Aegis 3g's steering paths.
 */
import { describe, expect, it } from 'vitest';
import { validateKindPayload } from '@a-company/gnomon-contracts';
import { bashSrcOf, causeOfSrc, editPathOf, editTargetOf, mcpSrcOf, mcpToolParts, paradigmSteers, paradigmWriteOf, skillSrcOf, steeringPath, toolOfSrc, UNNAMED } from '../src/kernel/supervisor/intake-sources.js';

const none = () => false;

describe('#intake-sources', () => {
  it('mcp tool names split at the first `__` after the prefix; a name the contract refuses is unnamed', () => {
    expect(mcpToolParts('mcp__probeecho__echo')).toEqual({ server: 'probeecho', tool: 'echo' });
    expect(mcpToolParts('mcp__a__b__c')).toEqual({ server: 'a', tool: 'b__c' });
    expect(mcpToolParts('mcp____x')).toBeNull();
    expect(mcpToolParts('mcp__x__')).toBeNull();
    expect(mcpToolParts('Bash')).toBeNull();
    expect(mcpSrcOf({ server: 'bad name!', tool: 'echo' })).toEqual({ kind: 'mcp', server: UNNAMED, tool: 'echo' });
  });

  it('a third-party Skill is a source; paradigm, a staged repo skill and a bare name are not', () => {
    expect(skillSrcOf({ skill: 'thirdp:helper' }, none)).toEqual({ kind: 'skill', plugin: 'thirdp', skill: 'helper' });
    expect(skillSrcOf({ skill: 'paradigm:paradigm-builder' }, none)).toBeNull();
    expect(skillSrcOf({ skill: 'project:deploy' }, (p, s) => p === 'project' && s === 'deploy')).toBeNull();
    expect(skillSrcOf({ skill: 'project:other' }, (p, s) => p === 'project' && s === 'deploy')).toEqual({ kind: 'skill', plugin: 'project', skill: 'other' });
    expect(skillSrcOf({ skill: 'plain' }, none)).toBeNull();
    expect(skillSrcOf({ skill: ':x' }, none)).toBeNull();
    expect(skillSrcOf({}, none)).toBeNull();
    expect(skillSrcOf({ skill: 'we ird:x y' }, none)).toEqual({ kind: 'skill', plugin: UNNAMED, skill: UNNAMED });
  });

  it('every source names its cause and tool; rows built from them validate', () => {
    const bash = bashSrcOf({ class: 'gh-read', host: 'github.com' });
    expect([causeOfSrc(bash), toolOfSrc(bash)]).toEqual(['bash-network', 'Bash']);
    expect(causeOfSrc({ kind: 'skill', plugin: 'a', skill: 'b' })).toBe('plugin-skill');
    expect(causeOfSrc({ kind: 'mcp', server: 'a', tool: 'b' })).toBe('mcp-outside');
    expect(bashSrcOf({ class: 'http-client' })).toEqual({ kind: 'bash', class: 'http-client' });
  });

  it('C4: edit targets and first-party Paradigm writes (reads are not writes)', () => {
    expect(editTargetOf('Write', { file_path: '/r/a.txt' })).toBe('/r/a.txt');
    expect(editTargetOf('NotebookEdit', { notebook_path: '/r/n.ipynb' })).toBe('/r/n.ipynb');
    expect(editTargetOf('Read', { file_path: '/r/a.txt' })).toBeNull();
    // the record of a write is capped; the path itself is not
    expect(editTargetOf('Write', { file_path: `/${'a'.repeat(4096)}` })).toBeNull();
    expect(editPathOf('Write', { file_path: `/${'a'.repeat(4096)}` })).toHaveLength(4097);
    expect(editPathOf('NotebookEdit', { file_path: '/r/n.ipynb' })).toBe('/r/n.ipynb');
    expect(paradigmWriteOf('mcp__paradigm__paradigm_lore', { op: 'record' })).toEqual({ op: 'paradigm_lore.record' });
    expect(paradigmWriteOf('mcp__paradigm__paradigm_task', { op: 'update', id: 'T-2026-12-01-002' })).toEqual({ op: 'paradigm_task.update', id: 'T-2026-12-01-002' });
    expect(paradigmWriteOf('mcp__paradigm__paradigm_lore', { op: 'search' })).toBeNull();
    expect(paradigmWriteOf('mcp__paradigm__paradigm_status', {})).toBeNull();
    expect(paradigmWriteOf('mcp__other__x', {})).toBeNull();
    expect(paradigmSteers('paradigm_lore.record')).toBe(true);
    expect(paradigmSteers('paradigm_task.create')).toBe(false);
    expect(validateKindPayload('paradigm.written', { hsid: 'hsid:v1:01HZZZZZZZZZZZZZZZZZZZZZZZ', op: 'paradigm_task.update', id: 'T-2026-12-01-002', tainted: true })).toEqual([]);
  });

  it('Aegis 3g: steering paths', () => {
    for (const p of ['.purpose', 'src/x/.purpose', 'README.md', 'pkg/README', 'readme.txt', 'docs/a.md', 'docs/g/b/c.md', 'CLAUDE.md', 'x/AGENTS.md', '.claude/settings.json', '.claude/skills/a/SKILL.md', 'skills/foo/SKILL.md', 'plugin/skills/foo/run.sh']) expect([p, steeringPath(p)]).toEqual([p, true]);
    for (const p of ['src/a.ts', 'docs/a.png', 'sub/docs/a.md', 'readmes/x.ts', 'skills']) expect([p, steeringPath(p)]).toEqual([p, false]);
  });
});
