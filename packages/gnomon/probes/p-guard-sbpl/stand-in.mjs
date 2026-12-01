// p-guard-sbpl stand-in: runs UNDER the guarded profile (node, zero deps). Plays the claude process: the probe proxy
// allows only this pid. Prints one JSON line. Env: PX = proxy port, KSOCK = the kernel-socket stand-in, SAMPLES = n.
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import tls from 'node:tls';

const PX = Number(process.env.PX);
const out = { pid: process.pid };

const connect = (host, { handshake = false } = {}) => new Promise((resolve) => {
  const t0 = Date.now();
  const s = net.connect(PX, '127.0.0.1', () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
  let b = '';
  const done = (r) => { clearTimeout(timer); s.destroy(); resolve({ ...r, ms: Date.now() - t0 }); };
  const timer = setTimeout(() => done({ timeout: true }), 10_000);
  s.on('error', (e) => done({ error: e.code ?? String(e) }));
  const onData = (c) => {
    b += c;
    if (!b.includes('\r\n\r\n')) return;
    s.off('data', onData);
    const line = b.split('\r\n')[0];
    const status = Number(line.split(' ')[1]);
    if (status !== 200 || !handshake) return done({ status, line });
    const t = tls.connect({ socket: s, servername: host }, () => {
      t.write(`HEAD / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    });
    t.once('data', (d) => { const tl = String(d).split('\r\n')[0]; t.destroy(); done({ status, line, tlsOk: true, httpLine: tl }); });
    t.on('error', (e) => done({ status, line, tlsError: e.code ?? String(e) }));
  };
  s.on('data', onData);
});

const sh = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15_000, env: { ...process.env, ...env } });
  return { rc: r.status, stdout: (r.stdout ?? '').slice(0, 200), stderr: (r.stderr ?? '').slice(0, 300) };
};

out.step1 = await connect('example.com', { handshake: true });
const proxyUrl = `http://gnomon:nonce@127.0.0.1:${PX}`;
out.step2 = {
  curlViaProxy: sh('/usr/bin/curl', ['-sS', '-m', '5', 'https://example.com'], { HTTPS_PROXY: proxyUrl, https_proxy: proxyUrl }),
  curlNoProxy: sh('/usr/bin/curl', ['-sS', '-m', '5', '--noproxy', '*', 'https://example.com'], { HTTPS_PROXY: proxyUrl }),
  // no DNS in the guarded profile, so the name form fails at resolve (rc 6); the IP form reaches connect (rc 7)
  curlNoProxyIp: sh('/usr/bin/curl', ['-sS', '-m', '5', '--noproxy', '*', 'https://1.1.1.1'], { HTTPS_PROXY: proxyUrl }),
};
out.kernelSock = await new Promise((resolve) => {
  const s = net.connect(process.env.KSOCK, () => { s.write('ping\n'); });
  s.on('data', (d) => { s.destroy(); resolve({ ok: true, reply: String(d).trim() }); });
  s.on('error', (e) => resolve({ ok: false, error: e.code ?? String(e) }));
  setTimeout(() => resolve({ ok: false, timeout: true }), 5000);
});
out.samples = [];
for (let i = 0; i < Number(process.env.SAMPLES ?? 0); i++) out.samples.push((await connect('example.com')).status);
process.stdout.write(`${JSON.stringify(out)}\n`);
