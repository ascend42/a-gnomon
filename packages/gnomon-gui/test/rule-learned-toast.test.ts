/**
 * TD-2026-11-29-483 (8.2.3 approvals-friction slice A): the "Rule learned: … · Revoke" toast says exactly what passes
 * next time and what still asks (the old "Always rule saved: no card next time" was false for an exact rule); the Rules
 * view says how each rule was made; an auto-passed claude-binary re-pin is a notify toast; a Claude Code MCP card's
 * per-tool Always is offered from its verified tool-scope node.
 */
import { describe, expect, it } from 'vitest';
import { MADE_TEXT, REPIN_TOAST, repinNoticeOf, repinRevertRequestOf, RULE_LEARNED_TOAST, ruleLearnedText, rulesStatusOf } from '../src/core/rules.js';
import { toolScopesOf } from '../src/core/render.js';
import { cardContentHash } from '../src/core/render.js';

describe('the Rule learned toast', () => {
  it('an exact Bash rule says a different command still asks (never "no card next time")', () => {
    const t = ruleLearnedText('exact', undefined, 'Bash');
    expect(t).toBe('Rule learned: this exact command passes in this repo. Any change to it still asks.');
    expect(ruleLearnedText(undefined, undefined, 'Bash')).toBe(t);
    expect(t).not.toMatch(/no card next time/);
  });
  it('each scope names what passes and what still asks', () => {
    expect(ruleLearnedText('prefix', JSON.stringify(['git', 'log']), 'Bash')).toBe('Rule learned: Bash commands starting "git log" pass in this repo. Any other command still asks.');
    expect(ruleLearnedText('file', undefined, 'Write')).toBe('Rule learned: edits to this file pass. Other files still ask.');
    expect(ruleLearnedText('repo-edits', undefined, 'Edit')).toBe('Rule learned: edits pass in this repo, as auto-edits allows. Commands still ask.');
    // Mika #158: a long prefix is capped at 40 characters (capName), never a wall of text
    const long = ruleLearnedText('prefix', JSON.stringify(['x'.repeat(60)]), 'Bash');
    expect(long.match(/"(.*)"/)![1]!.length).toBeLessThanOrEqual(40);
    expect(RULE_LEARNED_TOAST).toMatchObject({ key: 'Revoke', removing: 'Revoking…', removed: 'Rule removed: it asks again next time', ariaLabel: 'Revoke the rule just learned' });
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
    expect(MADE_TEXT.unlock).toBe('made while unlocked, no password');
    expect(MADE_TEXT.standing).toBe("made under today's standing grant");
  });
});

describe('the repin notify toast', () => {
  it('only for the kernel repin auto-pass row', () => {
    const row = { kind: 'approval.auto', payload: { tool: 'claude-binary', modeRef: 'repin:claude-binary', path: '/u/.local/share/claude/versions/2.1.305', inputHash: `sha256:${'c'.repeat(64)}` } };
    expect(repinNoticeOf(row)).toBe('Claude Code updated to 2.1.305 and trusted (same Anthropic signature). New sessions use it.');
    // Aegis #158: the toast's one key reverts to the previous copy
    expect(repinRevertRequestOf(row)).toEqual({ kind: 'request.repin.revert', payload: { to: 'c'.repeat(64) } });
    expect(repinRevertRequestOf({ ...row, payload: { ...row.payload, inputHash: 'nope' } })).toBeNull();
    expect(repinRevertRequestOf({ kind: 'approval.auto', payload: { tool: 'Bash', modeRef: 'rule:card:1', inputHash: `sha256:${'c'.repeat(64)}` } })).toBeNull();
    expect(REPIN_TOAST.key).toBe('Revert');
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
