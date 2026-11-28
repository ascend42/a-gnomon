#!/usr/bin/env node
// T-2026-11-28-004: a line-delimited JSON-RPC MCP stub for the relay tests (test/mod-mcp-relay.test.ts). Each tool is
// one behaviour the relay must carry; `log` (STUB_LOG env) records what the server received, one JSON per line.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';

const LOG = process.env.STUB_LOG;
const log = (o) => { if (LOG) fs.appendFileSync(LOG, `${JSON.stringify(o)}\n`); };
const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const TOOLS = [
  { name: 'echo', description: 'Echo the value v back', inputSchema: { type: 'object', properties: { v: { type: 'string' } }, required: ['v'] } },
  { name: 'slow', description: 'slow', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true, title: 'Slow' } },
  { name: 'hang', description: 'never answers', inputSchema: { type: 'object' } },
];
const asks = new Map();
let n = 1000;
const ask = (method, params) => new Promise((resolve) => { const id = ++n; asks.set(id, resolve); send({ jsonrpc: '2.0', id, method, params }); });
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line.trim()) void on(JSON.parse(line));
  }
});
async function on(m) {
  log(m);
  if (m.method === undefined) { asks.get(m.id)?.(m); asks.delete(m.id); return; }
  if (m.id === undefined) return; // notifications (initialized, cancelled) are logged only
  const reply = (result) => send({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') return reply({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'stub', version: '1' } });
  if (m.method === 'tools/list') return reply({ tools: TOOLS });
  if (m.method !== 'tools/call') return send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } });
  const a = m.params?.arguments ?? {};
  const text = (t) => reply({ content: [{ type: 'text', text: String(t) }] });
  switch (m.params?.name) {
    case 'echo': return text(`echo:${a.v ?? ''}:id=${m.id}`);
    case 'slow': return setTimeout(() => text(`slow:${a.v ?? ''}:id=${m.id}`), a.ms ?? 200);
    case 'hang': return undefined;
    case 'progress':
      send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: m.params?._meta?.progressToken ?? 1, progress: 1, total: 2 } });
      send({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'error', data: 'STUB-LOG' } });
      return text('progressed');
    case 'changed':
      send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
      return text('changed');
    case 'roots': { const r = await ask('roots/list', {}); return text(JSON.stringify(r)); }
    case 'sample': { const r = await ask('sampling/createMessage', { messages: [] }); return text(JSON.stringify(r)); }
    case 'big': return process.stdout.write(`${'x'.repeat(a.bytes ?? 2 * 1024 * 1024)}\n`);
    case 'crash': return process.exit(3);
    case 'grandchild': { const c = spawn('/bin/sleep', ['300'], { stdio: 'ignore' }); return text(String(c.pid)); }
    case 'env': return text(JSON.stringify(Object.keys(process.env).sort()));
    case 'envval': return text(process.env[a.k] ?? '');
    case 'write': try { fs.writeFileSync(a.path, a.data ?? 'x'); return text('wrote'); } catch (e) { return text(`refused:${e.code}`); }
    default: return text('?');
  }
}
