/**
 * Aegis 824 L2: the CONNECT proxy runs at most PEER_LOOKUPS_MAX peer lookups (lsof on darwin) at once. A CONNECT
 * arriving while every slot is busy is refused `peer-busy` with no lookup (fail closed); a freed slot is reused.
 */
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectProxy, PEER_LOOKUPS_MAX } from '../src/kernel/modhost/egress-proxy.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

const connect = (port: number): { head: Promise<string>; sock: net.Socket } => {
  const s = net.connect(port, '127.0.0.1', () => s.write('CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n'));
  const head = new Promise<string>((res) => {
    let b = '';
    s.on('data', (d) => {
      b += String(d);
      if (b.includes('\r\n\r\n')) res(b);
    });
    s.on('error', () => res(b || 'error'));
    s.on('close', () => res(b || 'closed'));
  });
  return { head, sock: s };
};

describe('#egress-proxy peer lookups are bounded (Aegis 824 L2)', () => {
  it(`the ${PEER_LOOKUPS_MAX + 1}th concurrent lookup is refused peer-busy; a freed slot is used again`, async () => {
    expect(PEER_LOOKUPS_MAX).toBe(4);
    const waiting: Array<() => void> = [];
    let lookups = 0;
    const refused: string[] = [];
    const p = new ConnectProxy({
      peer: () => {
        lookups++;
        return new Promise<readonly number[]>((r) => waiting.push(() => r([])));
      },
      decide: (_pids, host) => ({ allow: false, host, why: 'policy' }),
      onRefuse: (_h, why) => void refused.push(why),
    });
    const port = await p.listen();
    cleanups.push(() => p.close());
    const held = Array.from({ length: PEER_LOOKUPS_MAX }, () => connect(port));
    while (lookups < PEER_LOOKUPS_MAX) await new Promise((r) => setTimeout(r, 5));
    const extra = connect(port);
    expect(await extra.head).toMatch(/^HTTP\/1\.1 503/);
    expect(lookups).toBe(PEER_LOOKUPS_MAX); // the busy one ran no lookup
    expect(refused).toEqual(['peer-busy']);
    waiting.splice(0).forEach((f) => f());
    for (const h of held) expect(await h.head).toMatch(/^HTTP\/1\.1 403/);
    const again = connect(port);
    while (lookups < PEER_LOOKUPS_MAX + 1) await new Promise((r) => setTimeout(r, 5));
    waiting.splice(0).forEach((f) => f());
    expect(await again.head).toMatch(/^HTTP\/1\.1 403/);
    for (const h of [...held, extra, again]) h.sock.destroy();
  });
});
