// Shared by p-guard-sbpl, p-netguard and p-cc-sandbox (gnomon-taint/arky-d4-plan.md §2d, §2e, §3). Not a probe.
//   guardTail({proxyPort, kernelSock})  the §2d guarded rules, appended to a rendered session profile (last match wins).
//                                       The real variant is D2's sessionProfileSbpl(policy, x, guard); this is the probe's
//                                       stand-in for it.
//   startProxy({decide})                a probe-local CONNECT-only proxy on 127.0.0.1:<ephemeral>. Each CONNECT is
//                                       attributed by peer pid with lsof (§2e first form) and logged as
//                                       {host, port, peerPids, lsofMs, allowed, why, auth}.
//   peerPids(clientPort)                `/usr/sbin/lsof -nP -iTCP@127.0.0.1:<port> -sTCP:ESTABLISHED -Fp`, minus our pid.
//   stats(ms[])                         {n, median, p95, max}.
import { execFile } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';

const q = (s) => JSON.stringify(s);

// bindLocalhost: the §2d `(allow network-bind (local ip "localhost:*"))` line. p-guard-sbpl found that SBPL's
// `localhost` on network-bind also admits a 0.0.0.0 bind, so `false` (deny every IP bind) is the variant to compare.
// spawnMarker: an EXISTING file path denied for file-read-data; sandbox_check(pid, "file-read-data", PATH, marker) == 1
// then names every process of this spawn (the GNOMON_SPAWN env sweep alternative; see p-guard-sbpl step 7).
export function guardTail({ proxyPort, kernelSock, allowUnix = [], nsurlsessiond = true, bindLocalhost = true, spawnMarker = null }) {
  return [
    ';; gnomon guarded tail (probe stand-in for arky-d4-plan §2d) — last match wins',
    '(deny network-outbound)',
    `(allow network-outbound (remote ip "localhost:${proxyPort}"))`,
    ...[kernelSock, ...allowUnix].filter(Boolean).map((p) => `(allow network-outbound (remote unix-socket (path-literal ${q(p)})))`),
    '(deny network-bind (local ip "*:*"))',
    ...(bindLocalhost ? ['(allow network-bind (local ip "localhost:*"))'] : []),
    ...(nsurlsessiond ? ['(deny mach-lookup (global-name "com.apple.nsurlsessiond"))'] : []),
    ...(spawnMarker ? [`(deny file-read-data (literal ${q(spawnMarker)}))`] : []),
  ];
}

export function peerPids(clientPort) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    execFile('/usr/sbin/lsof', ['-nP', `-iTCP@127.0.0.1:${clientPort}`, '-sTCP:ESTABLISHED', '-Fp'], { timeout: 5000 }, (err, stdout) => {
      const pids = [...new Set(String(stdout ?? '').split('\n').filter((l) => l.startsWith('p')).map((l) => Number(l.slice(1))))].filter((p) => p !== process.pid);
      resolve({ pids, lsofMs: Math.round((performance.now() - t0) * 10) / 10, error: err && !stdout ? String(err.message).slice(0, 200) : null });
    });
  });
}

export const DENY_BODY = 'Gnomon: this session has no network (outside text came in). Use gnomon_run to ask for a command with network.';

/** decide({host, port, pids, auth}) -> {allow: boolean, why: string} */
export function startProxy({ decide }) {
  const log = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    // plain HTTP through HTTP_PROXY: never forwarded (CONNECT only)
    log.push({ at: Date.now(), method: req.method, host: req.headers.host ?? null, allowed: false, why: 'not-connect' });
    res.writeHead(403, { 'content-type': 'text/plain' }).end(DENY_BODY);
  });
  server.on('connection', (s) => { sockets.add(s); s.on('error', () => {}); s.on('close', () => sockets.delete(s)); });
  server.on('clientError', (_e, s) => s.destroy());
  server.on('connect', async (req, client, head) => {
    client.on('error', () => {});
    const [host, portS] = String(req.url ?? '').split(':');
    const port = Number(portS);
    const { pids, lsofMs, error } = await peerPids(client.remotePort);
    const auth = req.headers['proxy-authorization'] ? 'present' : 'absent';
    const d = port === 443 ? decide({ host, port, pids, auth }) : { allow: false, why: 'port-not-443' };
    const row = { at: Date.now(), host, port, peerPids: pids, lsofMs, lsofError: error, auth, allowed: d.allow, why: d.why };
    log.push(row);
    if (!d.allow) {
      client.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(DENY_BODY)}\r\nConnection: close\r\n\r\n${DENY_BODY}`);
      return;
    }
    const up = net.connect(port, host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    sockets.add(up);
    up.on('close', () => sockets.delete(up));
    up.on('error', (e) => { row.upstreamError = e.code ?? String(e); client.destroy(); });
    client.on('error', () => up.destroy());
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      log,
      close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
    }));
  });
}

export function stats(ms) {
  const a = [...ms].sort((x, y) => x - y);
  if (!a.length) return { n: 0 };
  const pick = (p) => a[Math.min(a.length - 1, Math.ceil(p * a.length) - 1)];
  return { n: a.length, median: pick(0.5), p95: pick(0.95), max: a.at(-1) };
}

// C source of a tiny helper for the spawn-marker sweep: `sbc <marker> <pid>…` prints "<pid> <sandbox_check result>"
// per pid (1 = that pid is denied the marker = it runs under this spawn's profile). The caller builds it with clang into
// a temp dir and deletes it. The marker must exist: sandbox_check also returns 1 for a missing path.
export const SBC_C = `#include <stdio.h>
#include <stdlib.h>
extern int sandbox_check(int pid, const char *op, int type, ...);
int main(int c, char **v){ for(int i=2;i<c;i++){int p=atoi(v[i]); printf("%d %d\\n",p,sandbox_check(p,"file-read-data",1,v[1]));} return 0; }
`;
