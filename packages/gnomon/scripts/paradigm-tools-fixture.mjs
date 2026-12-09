#!/usr/bin/env node
/**
 * Gnomon's own copy of Paradigm's staged tools/list and op-annotations (cut plan v2, 4.1 item 2; step 6f).
 *
 * test/fixtures/paradigm-tools-list.json and test/fixtures/paradigm-tool-annotations.json are the golden input of the
 * kernel's narrowing (test/capability-index.test.ts, test/tool-selector.test.ts). Before the split a-paradigm's
 * paradigm-mcp test wrote them from its source. Now a-gnomon keeps its own copy and checks it against the REAL
 * published bundle at the pinned version (scripts/fetch-paradigm.mjs): it runs dist/mcp-bundle/paradigm-mcp.mjs over
 * stdio in the STAGED mode (PARADIGM_GNOMON_STAGED=1, as the kernel runs it; TD-2026-10-27-833), in a worst-case
 * project (every feature detector on), with HOME at an empty temp folder, and reads tools/list and
 * paradigm://tool-annotations.
 *
 *   node packages/gnomon/scripts/paradigm-tools-fixture.mjs           check: tool names and annotations match
 *   node packages/gnomon/scripts/paradigm-tools-fixture.mjs --write   regenerate both fixtures from the bundle
 *   --bundle <dir>                                                    another bundle (default: the pinned one)
 *
 * test/paradigm-tools-fixture.test.ts runs the check on every darwin and linux test run.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TOOLS_FIXTURE = path.join(PKG_ROOT, 'test', 'fixtures', 'paradigm-tools-list.json');
export const ANN_FIXTURE = path.join(PKG_ROOT, 'test', 'fixtures', 'paradigm-tool-annotations.json');
export const ANNOTATIONS_URI = 'paradigm://tool-annotations';

/** The worst-case project a-paradigm's fixture test used: every feature detector finds its file. */
function worstCaseProject(root) {
  for (const d of ['wisdom', 'history', 'lore', 'tasks', 'protocols', 'agents', 'notebooks', 'university']) fs.mkdirSync(path.join(root, '.paradigm', d), { recursive: true });
  const files = {
    '.paradigm/config.yaml': 'project: worst\nsentinel: true\n',
    '.paradigm/habits.yaml': 'habits: []\n',
    '.paradigm/flows.yaml': 'flows: {}\n',
    '.paradigm/fixtures.yaml': 'fixtures: {}\n',
    '.paradigm/agents.yaml': 'agents: {}\n',
    '.paradigm/aspect-graph.db': '',
    '.paradigm/scan-index.json': '{}',
    'nevr.yaml': 'name: x\n',
    'a.persona': 'id: a\n',
  };
  for (const [rel, body] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), body);
}

/** Run the bundle and read its staged tools/list and op-annotations document. */
export async function liveList(bundleDir, o = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8'));
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-ptf-')));
  const project = path.join(base, 'worst');
  const home = path.join(base, 'home');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  worstCaseProject(project);
  const env = { PATH: process.env.PATH ?? '', HOME: home, USERPROFILE: home, PARADIGM_GNOMON_STAGED: '1' };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const child = spawn(process.execPath, [path.join(bundleDir, manifest.entry)], { cwd: project, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let buf = '';
  let stderr = '';
  let nextId = 0;
  const failAll = (err) => {
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // not a JSON-RPC frame
      }
      const p = msg.id != null ? pending.get(msg.id) : undefined;
      if (!p) continue;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message ?? JSON.stringify(msg.error)}`));
      else p.resolve(msg.result);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => {
    stderr = (stderr + d).slice(-4000);
  });
  child.on('exit', (code) => failAll(new Error(`paradigm-mcp exited (${code}) before answering: ${stderr.trim()}`)));
  child.on('error', failAll);
  const timeoutMs = o.timeoutMs ?? 30_000;
  const request = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const t = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method}: no answer in ${timeoutMs} ms`));
      }, timeoutMs);
      pending.set(id, { method, resolve: (r) => (clearTimeout(t), resolve(r)), reject: (e) => (clearTimeout(t), reject(e)) });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  try {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'gnomon-tools-fixture', version: '1' } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const tools = [];
    let cursor;
    do {
      const page = await request('tools/list', cursor ? { cursor } : {});
      tools.push(...(page.tools ?? []));
      cursor = page.nextCursor;
    } while (cursor);
    const read = await request('resources/read', { uri: ANNOTATIONS_URI });
    const text = read.contents?.find((c) => c.uri === ANNOTATIONS_URI)?.text ?? read.contents?.[0]?.text;
    if (typeof text !== 'string') throw new Error(`${ANNOTATIONS_URI}: no text content`);
    return { tools, annotations: JSON.parse(text) };
  } finally {
    child.removeAllListeners('exit');
    child.kill();
    fs.rmSync(base, { recursive: true, force: true });
  }
}

/** Differences between the fixtures and a live list ([] when they match). */
export function fixtureProblems(live, files = { tools: TOOLS_FIXTURE, annotations: ANN_FIXTURE }) {
  const problems = [];
  const fixture = JSON.parse(fs.readFileSync(files.tools, 'utf8'));
  const have = new Set(fixture.tools.map((t) => t.name));
  const want = new Set(live.tools.map((t) => String(t.name)));
  for (const n of [...want].sort()) if (!have.has(n)) problems.push(`tools: ${n} is listed by the bundle but not in the fixture`);
  for (const n of [...have].sort()) if (!want.has(n)) problems.push(`tools: ${n} is in the fixture but not listed by the bundle`);
  const ann = JSON.parse(fs.readFileSync(files.annotations, 'utf8'));
  if (JSON.stringify(canonical(ann)) !== JSON.stringify(canonical(live.annotations))) problems.push('annotations: the fixture differs from the bundle\'s paradigm://tool-annotations');
  return problems;
}

const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);

export function writeFixtures(live) {
  fs.writeFileSync(TOOLS_FIXTURE, `${JSON.stringify({ tools: live.tools }, null, 2)}\n`);
  fs.writeFileSync(ANN_FIXTURE, `${JSON.stringify(live.annotations, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  const write = argv.includes('--write');
  const bi = argv.indexOf('--bundle');
  try {
    let bundle;
    if (bi >= 0) {
      bundle = path.resolve(argv[bi + 1] ?? '');
    } else {
      const { fetchParadigm } = await import(pathToFileURL(path.join(PKG_ROOT, '..', '..', 'scripts', 'fetch-paradigm.mjs')).href);
      bundle = fetchParadigm().bundleDir;
    }
    const live = await liveList(bundle);
    if (write) {
      writeFixtures(live);
      process.stdout.write(`paradigm-tools-fixture: wrote ${live.tools.length} tools and the annotations from ${bundle}\n`);
    } else {
      const problems = fixtureProblems(live);
      for (const p of problems) process.stderr.write(`paradigm-tools-fixture: ${p}\n`);
      if (problems.length) {
        process.stderr.write('paradigm-tools-fixture: regenerate with --write\n');
        process.exit(1);
      }
      process.stdout.write(`paradigm-tools-fixture: ${live.tools.length} tools and the annotations match ${bundle}\n`);
    }
  } catch (e) {
    process.stderr.write(`paradigm-tools-fixture: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  }
}
