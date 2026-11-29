/**
 * TD-2026-11-29-483 (8.2.3 approvals-friction slice A): the "Rule learned: … · Revoke" toast says exactly what passes
 * next time and what still asks (the old "Always rule saved: no card next time" was false for an exact rule); the Rules
 * view says how each rule was made; an auto-passed claude-binary re-pin is a notify toast; a Claude Code MCP card's
 * per-tool Always is offered from its verified tool-scope node.
 */
import { describe, expect, it } from 'vitest';
import { MADE_TEXT, repinNoticeOf, ruleLearnedText, rulesStatusOf } from '../src/core/rules.js';
import { toolScopesOf } from '../src/core/render.js';
import { cardContentHash } from '../src/core/render.js';

describe('the Rule learned toast', () => {
  it('an exact Bash rule says a different command still asks (never "no card next time")', () => {
    const t = ruleLearnedText('exact', undefined, 'Bash');
    expect(t).toBe('Rule learned: this exact command passes in this repo. A different command, even by one word, still asks.');
    expect(ruleLearnedText(undefined, undefined, 'Bash')).toBe(t);
    expect(t).not.toMatch(/no card next time/);
  });
  it('each scope names what passes and what still asks', () => {
    expect(ruleLearnedText('prefix', JSON.stringify(['git', 'log']), 'Bash')).toBe('Rule learned: Bash commands starting "git log" pass in this repo. Any other command still asks.');
    expect(ruleLearnedText('file', undefined, 'Write')).toMatch(/edits to this file pass .* Other files still ask\./);
    expect(ruleLearnedText('repo-edits', undefined, 'Edit')).toMatch(/Commands still ask\.$/);
    expect(ruleLearnedText('tool', undefined, 'mcp__paradigm__paradigm_lore', { tool: 'paradigm_lore record', server: 'paradigm' })).toBe('Rule learned: paradigm_lore record on paradigm passes in this repo, any arguments. Other tools still ask.');
    expect(ruleLearnedText('exact', undefined, 'WebFetch')).toBe('Rule learned: this exact WebFetch call passes in this repo. Different arguments still ask.');
    // a malformed prefix falls back to the exact wording, never an empty quote
    expect(ruleLearnedText('prefix', 'not json', 'Bash')).toMatch(/this exact command/);
  });
});

describe('how a rule was made (status.rules[].made)', () => {
  it('reads the closed set and drops anything else', () => {
    const st = rulesStatusOf({ rules: { built: true, rules: [
      { ruleId: 'card:1', words: 'w', repoKey: 'k', state: 'on', made: 'unlock' },
      { ruleId: 'card:2', words: 'w', repoKey: 'k', state: 'on', made: 'password' },
      { ruleId: 'card:3', words: 'w', repoKey: 'k', state: 'on', made: 'forged' },
    ] } });
    expect(st.rules.map((r) => r.made)).toEqual(['unlock', 'password', null]);
    expect(MADE_TEXT.unlock).toBe('made under the unlock, no password');
  });
});

describe('the repin notify toast', () => {
  it('only for the kernel repin auto-pass row', () => {
    expect(repinNoticeOf({ kind: 'approval.auto', payload: { tool: 'claude-binary', modeRef: 'repin:claude-binary', path: '/u/.local/share/claude/versions/2.1.305' } })).toBe('Claude Code updated to 2.1.305: Gnomon re-pinned it (same Anthropic signature, newer version). New sessions run it.');
    expect(repinNoticeOf({ kind: 'approval.auto', payload: { tool: 'Bash', modeRef: 'rule:card:1' } })).toBeNull();
    expect(repinNoticeOf({ kind: 'approval.decide', payload: { tool: 'claude-binary', modeRef: 'repin:claude-binary' } })).toBeNull();
  });
});

describe('the Claude Code MCP per-tool Always offer', () => {
  it('comes from a verified tool-scope node carrying ccTool; a forged node offers nothing', () => {
    const detail = { tool: 'mcp__paradigm__paradigm_lore', ccTool: { server: 'paradigm', tool: 'paradigm_lore', op: 'record' }, toolScopes: ['tool'] };
    const base = { kind: 'permission', block: { type: 'kernel-card', children: [{ type: 'tool-scope', detail }] } } as Record<string, unknown>;
    const card = { ...base, contentHash: cardContentHash(base, detail) };
    expect(toolScopesOf(card)).toEqual({ tool: 'paradigm_lore record', server: 'paradigm' });
    expect(toolScopesOf({ ...card, contentHash: `sha256:${'0'.repeat(64)}` })).toBeNull();
  });
});
