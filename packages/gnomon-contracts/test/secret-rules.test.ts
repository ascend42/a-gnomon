/** secret-rules: the one pattern table (S1.2 ruling O4). The kernel's redactor is tested in gnomon (G-LOOP-27). */
import { describe, expect, it, vi } from 'vitest';
import { SECRET_MATCHERS, SECRET_RULE_KINDS, SECRET_RULES, compileSecretRules, secretKindsIn } from '../src/secret-rules.js';
import { CLIENT_API_DESCRIPTOR, CLIENT_API_ID } from '../src/client-api.js';

describe('secret-rules', () => {
  it('is a frozen ordered table of global rules that compile', () => {
    expect(Object.isFrozen(SECRET_RULES) && SECRET_RULES.every((r) => Object.isFrozen(r))).toBe(true);
    expect(SECRET_RULES.map((r) => r.kind)).toEqual([
      'private-key', 'private-key', 'aws-access-key', 'aws-secret', 'github-token', 'slack-token', 'anthropic-key', 'openai-key', 'jwt', 'npm-token', 'stripe-key', 'gitlab-token', 'url-password', 'google-api-key', 'bearer', 'generic-secret',
    ]);
    expect(SECRET_RULE_KINDS).toHaveLength(15);
    const compiled = compileSecretRules();
    expect(compiled).toHaveLength(SECRET_RULES.length);
    compiled.forEach((c, i) => {
      expect(c.re.source).toBe(new RegExp(SECRET_RULES[i]!.source).source);
      expect(c.re.global).toBe(true);
      expect(c.re.flags).toBe(SECRET_RULES[i]!.flags);
      expect(c.group).toBe(SECRET_RULES[i]!.group);
    });
    expect(compileSecretRules()[0]!.re).not.toBe(compiled[0]!.re);
  });

  it('secretKindsIn reports kinds only, each once, and keeps no state between calls', () => {
    const aws = `AKIA${'Q7RX'.repeat(4)}`;
    const gh = `ghp_${'a1B2'.repeat(9)}`;
    for (let i = 0; i < 3; i++) expect(secretKindsIn(`a ${aws} b ${aws} c ${gh}`)).toEqual(['aws-access-key', 'github-token']);
    expect(secretKindsIn(`postgres://user:${'p4ss'.repeat(3)}@db.invalid/x`)).toEqual(['url-password']);
    expect(secretKindsIn('-----BEGIN RSA PRIVATE KEY-----\nabc')).toEqual(['private-key']);
    expect(secretKindsIn('An ordinary sentence about tokens and keys.')).toEqual([]);
    expect(secretKindsIn('')).toEqual([]);
  });

  it('is not an input of the client API descriptor', () => {
    const text = JSON.stringify(CLIENT_API_DESCRIPTOR);
    expect(text.includes('PRIVATE KEY')).toBe(false);
    expect(text.includes('generic-secret')).toBe(false);
  });

  it('clientApiId is the same whatever this file holds (computed again over an empty table and no matchers)', async () => {
    vi.resetModules();
    vi.doMock('../src/secret-rules.js', () => ({ SECRET_RULES: [], SECRET_RULE_KINDS: [], SECRET_MATCHERS: [], compileSecretRules: () => [], secretKindsIn: () => ['mocked'] }));
    try {
      const all = await import('../src/index.js');
      expect(all.secretKindsIn('x')).toEqual(['mocked']);
      expect(all.CLIENT_API_ID).toBe(CLIENT_API_ID);
    } finally {
      vi.doUnmock('../src/secret-rules.js');
      vi.resetModules();
    }
  });
});

describe('SECRET_MATCHERS: the rules, matched in time that grows with the length of the text', () => {
  it('has one matcher per rule in table order; the rules matched by hand are the ones they were written from', () => {
    expect(SECRET_MATCHERS.map((m) => m.kind)).toEqual(SECRET_RULES.map((r) => r.kind));
    expect(SECRET_RULES.filter((r) => ['jwt', 'url-password', 'generic-secret'].includes(r.kind)).map((r) => `${r.source} ${r.flags} ${r.group ?? ''}`)).toMatchInlineSnapshot(`
      [
        "\\beyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,} g ",
        "(\\b[a-z][a-z0-9+.-]*:\\/\\/[^\\s:/@]+:)([^\\s@/]+)(@) gi 2",
        "(\\b[A-Za-z0-9_.-]*(?:api[_-]?key|apikey|secret|token|passw(?:or)?d|passwd|credential)[A-Za-z0-9_.-]*)(["']?\\s*[:=]\\s*["']?)([^\\s"',;]{8,}) gi 3",
      ]
    `);
  });

  it('every matcher finds exactly the matches and values its regex finds, in 20,000 random texts', () => {
    const parts = ['token', 'secret', 'api_key', 'API-key', 'passwd', 'password', 'credential', 'pass', 'a', 'Z', '9', '_', '-', '.', ':', '=', ' ', '\n', '"', "'", ',', '/', '://', 'http://', 'u:p@', '@', '+', '\u00e9', 'abcdefgh', 'x1y2z3w4v5', 'eyJ', 'eyJabcdefgh', '.eyJabcdefgh.', 'eyJabcdefgh.eyJabcdefgh.abcdefgh', '-----BEGIN ', '-----END ', 'RSA ', 'PRIVATE KEY-----', 'PRIVATE KEY BLOCK-----', 'AKIA' + 'Q7RX'.repeat(4), 'ghp_' + 'a1B2'.repeat(9), 'npm_' + 'a1B2'.repeat(9), 'sk-ant-', 'sk-', 'xoxb-', 'glpat-', 'sk_live_', 'AIza', 'AIza' + 'b'.repeat(35), 'a1B2'.repeat(9), 'aws_secret_access_key', 'Authorization: Bearer ', '[REDACTED:x]'];
    let seed = 11;
    const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const regexes = compileSecretRules();
    const found = new Map<string, number>();
    for (let i = 0; i < 20_000; i++) {
      const t = Array.from({ length: 2 + rnd(12) }, () => parts[rnd(parts.length)]!).join('');
      regexes.forEach((r, k) => {
        const want = [...t.matchAll(r.re)].map((m) => {
          const from = r.group === undefined ? 0 : m.slice(1, r.group).join('').length;
          const value = r.group === undefined ? m[0] : m[r.group]!;
          return { start: m.index, end: m.index + m[0].length, valueStart: m.index + from, valueEnd: m.index + from + value.length };
        });
        const got = SECRET_MATCHERS[k]!.find(t);
        if (JSON.stringify(got) !== JSON.stringify(want)) expect(got, `${r.kind} in ${JSON.stringify(t)}`).toEqual(want);
        found.set(r.kind, (found.get(r.kind) ?? 0) + want.length);
      });
    }
    for (const kind of SECRET_RULE_KINDS) expect(found.get(kind), kind).toBeGreaterThan(5);
  });

  it('jwt: each part at and just under its shortest length', () => {
    const rule = compileSecretRules().find((r) => r.kind === 'jwt')!;
    const find = SECRET_MATCHERS.find((m) => m.kind === 'jwt')!.find;
    for (const [x, y, z] of [[8, 8, 8], [7, 8, 8], [8, 7, 8], [8, 8, 7]] as const) {
      const t = `eyJ${'a'.repeat(x)}.eyJ${'b'.repeat(y)}.${'c'.repeat(z)}`;
      expect(find(t).length, t).toBe(x + y + z === 24 ? 1 : 0);
      expect(find(t).length, t).toBe([...t.matchAll(rule.re)].length);
    }
  });

  const HOSTILE = ['a', 'a.', 'token.', 'a.a.token.', '-eyJ', '-eyJaaaaaaaa.eyJ', 'eyJaaaaaaaa.eyJaaaaaaaa-', 'a://b:', 'a://', 'sk-', 'xoxb-', 'glpat-', '-----BEGIN A ', '-----END A ', '-----BEGIN PRIVATE KEY-----', 'aws_secret_access_key ', 'Authorization: ', 'password=', ' ', '\n'];
  for (const unit of HOSTILE) {
    it(`secretKindsIn reads 256 KB of ${JSON.stringify(unit)} in under a second`, () => {
      const text = unit.repeat(Math.ceil((256 * 1024) / unit.length));
      const t = performance.now();
      secretKindsIn(text);
      expect(performance.now() - t).toBeLessThan(1000); // measured: at most 20 ms
    });
  }
});
