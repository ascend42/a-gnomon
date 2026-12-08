// Step 2 dry run: classify a-paradigm lore, decisions and tasks as G (Gnomon), P (Paradigm) or B (both).
// Usage: node classify.mjs <a-paradigm clone at B> <live a-paradigm checkout (for ignored tasks)> <out dir>
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire('/Users/ascend/Documents/GitHub/a-paradigm/package.json');
const yaml = require('js-yaml');

const [root, live, out] = process.argv.slice(2);
const walk = (dir, pred, acc = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, pred, acc); else if (pred(p)) acc.push(p);
  }
  return acc;
};
const load = (f) => { try { return yaml.load(fs.readFileSync(f, 'utf8')) ?? {}; } catch { return null; } };

// 1. Symbol index: symbol id -> set of defining .purpose dirs.
const SECTIONS = { components: '#', features: '#', states: '#', flows: '$', signals: '!', aspects: '~', gates: '^' };
const defs = new Map();
const add = (sym, dir) => { if (!defs.has(sym)) defs.set(sym, new Set()); defs.get(sym).add(dir); };
for (const f of walk(root, (p) => path.basename(p) === '.purpose')) {
  const doc = load(f); if (!doc) continue;
  const dir = path.relative(root, path.dirname(f)) || '.';
  for (const [sec, pre] of Object.entries(SECTIONS)) {
    const v = doc[sec]; if (!v) continue;
    const ids = Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : x?.id ?? x?.name)) : Object.keys(v);
    for (const id of ids) if (id) add(pre + String(id).replace(/^[#$!~^]/, ''), dir);
  }
}
const portal = load(path.join(root, 'portal.yaml'));
if (portal?.gates) for (const g of Object.keys(portal.gates)) add('^' + g.replace(/^\^/, ''), 'portal.yaml');

const isGnomonDir = (d) => /^packages\/gnomon[^/]*(\/|$)/.test(d);
const norm = (s) => { s = String(s).trim(); return /^[#$!~^]/.test(s) ? s : '#' + s; };
const isGnomonTag = (t) => /gnomon|table-talk/i.test(String(t));

function classify(symbols, tags) {
  const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : typeof x === "object" ? Object.keys(x) : [x]);
  symbols = arr(symbols).flat(); tags = arr(tags);
  const res = { g: [], p: [], unresolved: [] };
  for (const raw of symbols) {
    const s = norm(raw); const dirs = defs.get(s);
    if (!dirs) { res.unresolved.push(s); continue; }
    const g = [...dirs].some(isGnomonDir), p = [...dirs].some((d) => !isGnomonDir(d));
    if (g && !p) res.g.push(s); else if (p && !g) res.p.push(s); else { res.g.push(s); res.p.push(s); }
  }
  // Unresolved symbols named gnomon-* count as Gnomon (spec-only or not-yet-built nodes); others as Paradigm.
  for (const s of res.unresolved) (/^[#$!~^]gnomon/.test(s) ? res.g : res.p).push(s);
  const gTags = tags.filter(isGnomonTag).length;
  let cls;
  if (res.g.length && res.p.length) cls = 'B';
  else if (res.g.length) cls = 'G';
  else if (res.p.length) cls = 'P';
  else cls = gTags && gTags === tags.length ? 'G' : gTags ? 'B?' : 'P';
  return { cls, ...res };
}

// 2. Decisions.
const rows = [];
const decDir = path.join(root, '.paradigm/decisions');
const decClass = new Map();
for (const f of fs.readdirSync(decDir).filter((x) => x.endsWith('.yaml'))) {
  const d = load(path.join(decDir, f)); if (!d) { rows.push({ kind: 'decision', file: `.paradigm/decisions/${f}`, cls: '?', note: 'unparseable' }); continue; }
  const c = classify(d.symbols_affected ?? [], d.tags ?? []);
  decClass.set(d.id, c.cls);
  rows.push({ kind: 'decision', id: d.id, file: `.paradigm/decisions/${f}`, ...c });
}

// 3. Lore. Companion lore follows its decision.
for (const f of walk(path.join(root, '.paradigm/lore'), (p) => p.endsWith('.lore') || p.endsWith('.yaml'))) {
  const l = load(f); const rel = path.relative(root, f);
  if (!l || !l.id) { rows.push({ kind: 'lore', file: rel, cls: '?', note: 'unparseable or no id' }); continue; }
  const dec = l.references?.decision_id;
  if (dec && decClass.has(dec)) { rows.push({ kind: 'lore', id: l.id, file: rel, cls: decClass.get(dec), g: [], p: [], unresolved: [], note: `companion of ${dec}` }); continue; }
  const c = classify([].concat(l.symbols_touched ?? [], l.symbols_created ?? []), l.tags ?? []);
  rows.push({ kind: 'lore', id: l.id, file: rel, ...c });
}

// 4. Tasks (ignored by git; read from the live checkout). No symbol field: tags and blurb.
const taskRoot = path.join(live, '.paradigm/tasks');
if (fs.existsSync(taskRoot)) for (const f of walk(taskRoot, (p) => /\.(ya?ml|json)$/.test(p))) {
  const t = f.endsWith('.json') ? JSON.parse(fs.readFileSync(f, 'utf8')) : load(f);
  for (const task of Array.isArray(t) ? t : t?.tasks ?? [t]) {
    if (!task?.id || !String(task.id).startsWith('T-')) continue;
    const tags = task.tags ?? []; const text = `${task.blurb ?? ''} ${tags.join(' ')}`;
    const g = /gnomon|table-talk/i.test(text);
    const p = /paradigm(?!-)|\b(mcp|cli|sentinel|university|conductor|classroom|habits|lore|purpose)\b/i.test(text.replace(/@a-company\/gnomon|gnomon/gi, ''));
    const cls = g && !p ? 'G' : g && p ? 'B?' : 'P';
    rows.push({ kind: 'task', id: task.id, file: path.relative(live, f), cls, status: task.status, g: [], p: [], unresolved: [] });
  }
}

// 5. Outputs.
fs.mkdirSync(out, { recursive: true });
const count = {};
for (const r of rows) { const k = `${r.kind}:${r.cls}`; count[k] = (count[k] ?? 0) + 1; }
fs.writeFileSync(path.join(out, 'classification.json'), JSON.stringify({ base: process.env.BASE, generated: new Date().toISOString(), counts: count, symbolsIndexed: defs.size, rows }, null, 2));
const ambiguous = rows.filter((r) => /\?/.test(r.cls) || (r.unresolved?.length && r.cls !== 'P'));
fs.writeFileSync(path.join(out, 'ambiguous.txt'), ambiguous.map((r) => `${r.cls}\t${r.kind}\t${r.id ?? ''}\t${r.file}\tunresolved=${(r.unresolved ?? []).join(',')}\tg=${(r.g ?? []).join(',')}\tp=${(r.p ?? []).join(',')}`).join('\n') + '\n');
console.log(JSON.stringify({ symbolsIndexed: defs.size, counts: count, ambiguous: ambiguous.length }, null, 1));
