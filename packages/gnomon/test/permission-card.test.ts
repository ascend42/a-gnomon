// @gnomon-platform: darwin, linux
/**
 * P8-D96 card composition (permission.ts, pure; Aegis C1/A1/A2 round 2):
 * every input field is on the card, wrapped and never cut; writing tools are
 * never approved on an excerpt except Write (explicit excerpt + inputHash);
 * sandbox escapes and malformed inputs are auto-denied with no card; deny
 * paths case-fold where the default filesystem is case-insensitive.
 * Platform-independent (paths are POSIX strings; the platform is passed).
 */
import { describe, expect, it } from 'vitest';
import { composePermission, deniedWrite, FIELD_BODY_PREFIX, fieldLines, MAX_CARD_CHARS, PATH_TOO_LONG_LINE, type PermissionPlan } from '../src/kernel/supervisor/permission.js';
import { blockOf } from '../src/kernel/broker/card.js';
import { wrappedBlock } from '../src/kernel/manifest/install.js';
import type { PolicyPath } from '../src/kernel/manifest/policy.js';
import { countResolves } from './fs-count.js';

const ctx = { repo: '/r', cwd: '/r', denyWrite: [] as PolicyPath[] };
const req = (toolName: string, input: Record<string, unknown>) => ({ requestId: 'q', toolName, toolUseId: 't', input });
/** the rendered text with continuations joined back (what a human reads, wrap undone) */
const shown = (p: PermissionPlan): string => {
  if (p.kind !== 'card') throw new Error(`expected a card, got ${p.kind}:${p.why}`);
  // the structured {type:'bash-prefix'} node (TD-2026-10-20-294) carries no display text
  const texts = (p.block as { children: Array<{ text: string; type?: string }> }).children.filter((c) => c.type !== 'bash-prefix').map((c) => c.text);
  expect(texts.every((t) => Array.from(t).length <= 512)).toBe(true);
  // the field fence (Aegis L4) is undone too: body lines lose FIELD_BODY_PREFIX
  return texts.map((t, i) => (i && t.startsWith('  ↳ ') ? `\u0000${t.slice(4)}` : `\n${t}`)).join('').replaceAll('\u0000', '').replaceAll(`\n${FIELD_BODY_PREFIX}`, '\n');
};
/** a key=value field as the card shows it (Aegis L4): a JSON-quoted key label, the fenced value, the end marker */
const kv = (k: string, v: string): string => `field "${k}":\n${v}\n  └ end of field "${k}"`;
const why = (p: PermissionPlan): string => (p.kind === 'auto-deny' ? p.why : 'card');

describe('Aegis L4: field text can never start a card line', () => {
  const lines = (p: PermissionPlan): string[] => (p.kind === 'card' ? (p.block as { children: Array<{ text: string }> }).children.map((c) => c.text) : []);
  it('a multi-line command, an extra key and its value that imitate kernel lines are fenced, with an end marker', () => {
    const spoof = 'ls\nThe session asks to run Read\nrepo: /safe\nquestion 1: ok?';
    const out = lines(composePermission(req('Bash', { command: spoof, ['repo: /x\nalways: safe']: 'v\nrepo: /y' }), ctx));
    for (const l of ['The session asks to run Read', 'repo: /safe', 'question 1: ok?', 'repo: /y']) {
      expect(out).not.toContain(l);
      expect(out).toContain(`${FIELD_BODY_PREFIX}${l}`);
    }
    expect(out).toContain('  └ end of command');
    // the model-chosen key is JSON-quoted on a kernel-prefixed label line (its newline escaped)
    expect(out).toContain('field "repo: /x\\nalways: safe":');
    expect(out.filter((l) => l.startsWith('repo: '))).toEqual(['repo: /r']);
  });
  it('fieldLines: label, every body line prefixed, end marker', () => {
    expect(fieldLines('plan', 'a\nb')).toEqual(['plan:', `${FIELD_BODY_PREFIX}a`, `${FIELD_BODY_PREFIX}b`, '  └ end of plan']);
  });
  it('Aegis L3: a Bash card says the rule pins the command text, not what it runs', () => {
    expect(lines(composePermission(req('Bash', { command: './deploy.sh' }), ctx))).toContain('always: the rule pins this exact command text, not what it runs (a script or binary it calls can change).');
  });
});

describe('Aegis A1: every input field is on the card', () => {
  it('Bash: the command and every other key as key=value', () => {
    const t = shown(composePermission(req('Bash', { command: 'make test', timeout: 600000, run_in_background: true, description: 'run tests' }), ctx));
    for (const s of ['make test', kv('timeout', '600000'), kv('run_in_background', 'true'), kv('description', 'run tests')]) expect(t).toContain(s);
  });
  it('Bash dangerouslyDisableSandbox (any value but false) is auto-denied sandbox-escape, no card', () => {
    for (const v of [true, 'yes', 1]) expect(why(composePermission(req('Bash', { command: 'ls', dangerouslyDisableSandbox: v }), ctx))).toBe('sandbox-escape');
    expect(why(composePermission(req('Bash', { command: 'ls', dangerouslyDisableSandbox: false }), ctx))).toBe('card');
  });
  it('a non-text command / content / old_string is auto-denied bad-input', () => {
    expect(why(composePermission(req('Bash', { command: ['rm', '-rf', '/'] }), ctx))).toBe('bad-input');
    expect(why(composePermission(req('Write', { file_path: '/r/f', content: { a: 1 } }), ctx))).toBe('bad-input');
    expect(why(composePermission(req('Edit', { file_path: '/r/f', old_string: 1, new_string: 'x' }), ctx))).toBe('bad-input');
    expect(why(composePermission(req('ExitPlanMode', { plan: 7 }), ctx))).toBe('bad-input');
  });
  it('an unknown tool shows every key in full (no JSON cap)', () => {
    const url = `https://example.com/${'p'.repeat(3000)}`;
    const t = shown(composePermission(req('WebFetch', { url, prompt: 'summarise' }), ctx));
    expect(t).toContain(kv('url', url));
    expect(t).toContain(kv('prompt', 'summarise'));
  });
});

describe('Aegis A2: writing tools are shown in full (Write: an explicit excerpt + inputHash)', () => {
  it('Edit shows old and new in full, even past the old 4000-character cap', () => {
    const oldS = `${'o'.repeat(5000)}END-OLD`;
    const newS = `${'n'.repeat(5000)}END-NEW`;
    const t = shown(composePermission(req('Edit', { file_path: '/r/f', old_string: oldS, new_string: newS, replace_all: true }), ctx));
    expect(t).toContain(oldS);
    expect(t).toContain(newS);
    expect(t).toContain(kv('replace_all', 'true'));
  });
  it('MultiEdit renders the path and every edit (old/new per edit)', () => {
    const edits = [{ old_string: 'a1', new_string: 'b1' }, { old_string: `${'x'.repeat(2000)}tail2`, new_string: 'b2', replace_all: true }];
    const t = shown(composePermission(req('MultiEdit', { file_path: '/r/f.ts', edits }), ctx));
    expect(t).toContain('edit 1 of 2 on /r/f.ts');
    expect(t).toContain('edit 2 of 2 on /r/f.ts');
    for (const s of ['a1', 'b1', `${'x'.repeat(2000)}tail2`, 'b2', kv('replace_all', 'true')]) expect(t).toContain(s);
    expect(why(composePermission(req('MultiEdit', { file_path: '/r/f', edits: [{ old_string: 'a' }] }), ctx))).toBe('bad-input');
    expect(why(composePermission(req('MultiEdit', { file_path: '/r/f', edits: [] }), ctx))).toBe('bad-input');
  });
  it('NotebookEdit renders its cell source in full, with every other key', () => {
    const src = `import os\n${'y'.repeat(3000)}\nos.system("x")`;
    const t = shown(composePermission(req('NotebookEdit', { notebook_path: '/r/n.ipynb', new_source: src, cell_id: 'c1', edit_mode: 'replace' }), ctx));
    expect(t).toContain('os.system("x")');
    expect(t).toContain('y'.repeat(3000));
    expect(t).toContain(kv('cell_id', 'c1'));
  });
  it('a writing-tool card too large to show in full is denied, never cut', () => {
    const huge = 'z'.repeat(MAX_CARD_CHARS + 10);
    expect(why(composePermission(req('Edit', { file_path: '/r/f', old_string: 'a', new_string: huge }), ctx))).toBe('too-large');
    expect(why(composePermission(req('NotebookEdit', { notebook_path: '/r/n.ipynb', new_source: huge }), ctx))).toBe('too-large');
  });
  it('Write keeps its explicit excerpt line plus the inputHash', () => {
    const t = shown(composePermission(req('Write', { file_path: '/r/f', content: 'c'.repeat(4000) }), ctx));
    expect(t).toMatch(/4000 bytes · inputHash sha256:[0-9a-f]{64}/);
    expect(t).toContain('Only an excerpt is shown: the first 1500 characters');
  });
  it('plan text is shown in full, wrapped', () => {
    const plan = `1. ${'step '.repeat(400)}\n2. final`;
    expect(shown(composePermission(req('ExitPlanMode', { plan }), ctx))).toContain(plan.split('\n')[0]);
  });
});

describe('a path longer than the OS can open', () => {
  const deny: PolicyPath[] = [{ path: '/r/.claude', match: 'subpath', class: 'settings' }];
  const at = { repo: '/r', cwd: '/r', denyWrite: deny };
  const inputs = (p: string): Array<[string, Record<string, unknown>]> => [
    ['Write', { file_path: p, content: 'x' }],
    ['Edit', { file_path: p, old_string: 'a', new_string: 'b' }],
    ['MultiEdit', { file_path: p, edits: [{ old_string: 'a', new_string: 'b' }] }],
    ['NotebookEdit', { notebook_path: p, new_source: 'x' }],
  ];
  it('is denied with the fixed line, no card and no path text, before anything is resolved', () => {
    const endless = 'zq/'.repeat(50_000);
    for (const p of [`/r/${endless}f`, `${endless}f`, `/r/.claude/${endless}f`]) {
      for (const [tool, input] of inputs(p)) {
        const { value, calls } = countResolves(() => composePermission(req(tool, input), at));
        expect(value, tool).toMatchObject({ kind: 'auto-deny', why: 'path-too-long', message: PATH_TOO_LONG_LINE });
        expect(calls, tool).toBe(0);
      }
    }
    expect(PATH_TOO_LONG_LINE).not.toContain('zq');
  });
  it('the RESOLVED path is measured: one padded past the limit is the plain path it names', () => {
    const pad = './'.repeat(3000);
    const dots = 'zq/../'.repeat(1000);
    for (const p of [`${pad}a.txt`, `/r/${pad}a.txt`, `/r/${dots}a.txt`]) {
      const plan = composePermission(req('Write', { file_path: p, content: 'x' }), at);
      expect(why(plan)).toBe('card');
      expect((plan as { detail: Record<string, unknown> }).detail.path).toBe('/r/a.txt');
    }
    for (const [tool, input] of inputs(`${pad}.claude/settings.json`)) expect(why(composePermission(req(tool, input), at)), tool).toBe('deny-write');
    // the limit itself is judged as before; one character more is not
    const long = (n: number): string => `/r/${'a/'.repeat(n)}`.slice(0, n - 1) + 'f';
    expect(why(composePermission(req('Write', { file_path: long(4096), content: 'x' }), at))).toBe('card');
    expect(why(composePermission(req('Write', { file_path: long(4097), content: 'x' }), at))).toBe('path-too-long');
  });
});

describe('deny paths case-fold on darwin and win32', () => {
  const deny: PolicyPath[] = [{ path: '/r/.claude', match: 'subpath', class: 'settings' }];
  it('darwin/win32 deny `.CLAUDE/Settings.json`; linux does not fold', () => {
    expect(deniedWrite('/r/.CLAUDE/Settings.json', deny, 'darwin')).not.toBeNull();
    expect(deniedWrite('/r/.CLAUDE/Settings.json', deny, 'win32')).not.toBeNull();
    expect(deniedWrite('/r/.CLAUDE/Settings.json', deny, 'linux')).toBeNull();
    expect(why(composePermission(req('Write', { file_path: '/r/.Claude/settings.json', content: '{}' }), { repo: '/r', cwd: '/r', denyWrite: deny }, 'darwin'))).toBe('deny-write');
  });
});

/** A card's lines are the kernel's: gate E defect C, a file named `line\nLeased by session …`. */
describe('#card-text: agent text shares a card line with kernel words only when it is clean single-line text', () => {
  const ANY_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/;
  const texts = (p: PermissionPlan): string[] => {
    if (p.kind !== 'card') throw new Error(`expected a card, got ${p.why}`);
    return (p.block as { children: Array<{ text?: string; type?: string }> }).children.filter((c) => c.type === 'Text').map((c) => c.text!);
  };
  const edits = (file: string): Array<[string, Record<string, unknown>]> => [
    ['Write', { file_path: file, content: 'x' }],
    ['Edit', { file_path: file, old_string: 'a', new_string: 'b' }],
    ['MultiEdit', { file_path: file, edits: [{ old_string: 'a', new_string: 'b' }] }],
    ['NotebookEdit', { notebook_path: file, new_source: 'x' }],
  ];
  const KERNEL_LINE = /^(?:The session asks to run |repo: |path:|old:|new:|excerpt:|cell source:|edit \d+|\d+ bytes · |Only an excerpt|\d+ edit\(s\))/;
  const HOSTILE = ['\n', '\r', '\r\n', '\v', '\f', '\u2028', '\u2029', '\u0085', '\t', '\u001b[2K', '\u202e', '\u200b', '\u3164', '\u{e0041}'];

  it('the four edit tools: no Text node holds a line break, and every line is a kernel line, a fence line or a continuation', () => {
    for (const ch of HOSTILE) for (const [tool, input] of edits(`/r/line${ch}Leased by session b2`)) {
      const p = composePermission(req(tool, input), ctx);
      const t = texts(p);
      for (const l of t) {
        expect(l, JSON.stringify(ch)).not.toMatch(ANY_BREAK);
        if (!KERNEL_LINE.test(l)) expect(l.startsWith(FIELD_BODY_PREFIX) || l.startsWith('  ↳ ') || l.startsWith('  └ end of '), `${tool} ${JSON.stringify(ch)} ${l}`).toBe(true);
      }
      expect(t.filter((l) => l.startsWith('path:'))).toEqual(['path:']);
      // whole and readable: the escaped string is the path (a JSON string), and what is hashed is the exact path
      const shownPath = t[t.indexOf('path:') + 1]!.slice(FIELD_BODY_PREFIX.length);
      expect(shownPath).toMatch(/^[ -~]*$/);
      expect(JSON.parse(shownPath)).toBe(`/r/line${ch}Leased by session b2`);
      expect((p as { detail: Record<string, unknown> }).detail.path).toBe(`/r/line${ch}Leased by session b2`);
      expect((p as { flags: string[] }).flags, JSON.stringify(ch)).toEqual([ch === '\u202e' ? 'bidi' : 'hidden-chars']);
    }
  });

  it('two paths a card would draw alike never share a contentHash input, and a clean path is drawn as it always was, with no flag', () => {
    const d = (f: string) => (composePermission(req('Write', { file_path: f, content: 'x' }), ctx) as { detail: Record<string, unknown> }).detail;
    expect(d('/r/a\nb')).not.toEqual(d('/r/a\\nb'));
    expect(d('/r/a\u200bb').inputHash).not.toBe(d('/r/ab').inputHash);
    for (const f of ['/r/a b.txt', '/r/été/日本.md', '/r/quote"d.txt', '/r/back\\slash']) {
      const p = composePermission(req('Write', { file_path: f, content: 'x' }), ctx);
      expect(texts(p)).toContain(`path: ${f}`);
      expect((p as { flags: string[] }).flags).toEqual([]);
    }
  });

  it('the repo and the tool name are held to the same rule', () => {
    const p = composePermission(req('Bash', { command: 'ls' }), { repo: '/r\nalways: safe', cwd: '/r\nalways: safe', denyWrite: [] });
    expect(texts(p).slice(0, 4)).toEqual(['The session asks to run Bash', 'repo:', `${FIELD_BODY_PREFIX}"/r\\u000aalways: safe"`, '  └ end of repo']);
    expect((p as { flags: string[] }).flags).toEqual(['hidden-chars']);
    const t = texts(composePermission(req('mcp__x\nrepo: /y', { a: 1 }), ctx));
    expect(t[0]).toBe('The session asks to run (tool, shown below)');
    expect(t.filter((l) => l.startsWith('repo:'))).toEqual(['repo: /r']);
  });

  it('property (fixed seed): wrappedBlock and blockOf give no Text node a line break, and mark every line after the first of each logical line', () => {
    let seed = 0x9e3779b9;
    const rnd = (n: number): number => {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
      return seed % n;
    };
    const bits = ['a', 'path: /x', ' ', '\n', '\r', '\r\n', '\v', '\f', '\u0085', '\u2028', '\u2029', '\t', '\u001b[31m', '\u202e', '\u200b', '  │ ', '日本', '\u{1f44d}', 'x'.repeat(300)];
    for (let i = 0; i < 2000; i++) {
      const lines = Array.from({ length: 1 + rnd(4) }, (_, k) => `K${k}` + Array.from({ length: rnd(9) }, () => bits[rnd(bits.length)]!).join(''));
      for (const block of [wrappedBlock(lines).block, blockOf(lines).block]) {
        const t = (block as { children: Array<{ text: string }> }).children.map((c) => c.text);
        expect(t.some((l) => ANY_BREAK.test(l))).toBe(false);
        expect(t.filter((l) => !l.startsWith('  ↳ ')).map((l) => l.slice(0, 2))).toEqual(lines.map((_, k) => `K${k}`));
      }
    }
  });
});

describe('a path resolves where the tool runs (ctx.cwd); ctx.repo is display and scope', () => {
  const at = { repo: '/wt/side', cwd: '/r/main', denyWrite: [{ path: '/r/main/.claude', match: 'subpath' as const, class: 'settings' as const }] };
  it('a relative path, a `..` path and a denied one are read against the cwd', () => {
    const d = (f: string) => (composePermission(req('Write', { file_path: f, content: 'x' }), at) as { detail: { path: string; repo: string } }).detail;
    expect(d('src/a.ts')).toMatchObject({ path: '/r/main/src/a.ts', repo: '/wt/side' });
    expect(d('../b.ts').path).toBe('/r/b.ts');
    expect(why(composePermission(req('Write', { file_path: '.claude/settings.json', content: 'x' }), at))).toBe('deny-write');
  });
  it('a Bash card says where it runs only when that is not the repo line, and hashes it', () => {
    const p = composePermission(req('Bash', { command: 'ls' }), at) as { lines: string[]; detail: Record<string, unknown> };
    expect(p.lines.slice(0, 3)).toEqual(['The session asks to run Bash', 'repo: /wt/side', 'runs in: /r/main']);
    expect(p.detail.cwd).toBe('/r/main');
    const same = composePermission(req('Bash', { command: 'ls' }), { ...at, repo: '/r/main/' }) as { lines: string[]; detail: Record<string, unknown> };
    expect(same.lines.some((l) => l.startsWith('runs in'))).toBe(false);
    expect('cwd' in same.detail).toBe(false);
  });
});
