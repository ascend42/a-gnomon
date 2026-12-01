// p-guard-sbpl step H5 (Aegis 824 H5): daemon couriers under the REAL guarded profile (sessionProfileSbpl(…, guard)).
// The guarded profile denies every outbound socket but the proxy port and the kernel socket; a process can still ask a
// system daemon (outside the sandbox) to fetch for it. Every case points at a LOCAL listener this probe runs, never the
// internet:
//   ls       a tiny clang program calls LSOpenCFURLRef(http://127.0.0.1:<port>/ls-<nonce>) — the default browser opens
//            a tab on the listener when LaunchServices is reachable (the page says it may be closed)
//   trustd   `security verify-cert -R ocsp` on a leaf whose intermediate is missing and whose AIA caIssuers and OCSP
//            URLs point at the listener (a throwaway local CA; trustd fetches missing intermediates and OCSP itself)
//   configd  scutil --get ComputerName / scutil -r 127.0.0.1 / scutil --dns (SystemConfiguration over mach)
//   dnssd    the probe registers gp-<nonce>.local -> 127.0.0.1 with `dns-sd -P` (multicast DNS on the LAN only);
//            the guarded process resolves it via dscacheutil (libinfo -> opendirectoryd), dns-sd -G (dnssd), python
//            getaddrinfo. A resolved name means a query left the process through a daemon.
// Each case runs under every profile in `profiles` ({name, sb}); `reached` = the listener saw that run's nonce path.
// SAFETY: the probe kills only processes it spawned (the dns-sd registrar, sandbox-exec children on timeout).
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const SBX = '/usr/bin/sandbox-exec';
const cut = (s, n = 300) => String(s ?? '').slice(0, n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LS_C = `#include <CoreServices/CoreServices.h>
#include <stdio.h>
#include <string.h>
int main(int argc, char **argv) {
  CFURLRef u = CFURLCreateWithBytes(NULL, (const UInt8 *)argv[1], (CFIndex)strlen(argv[1]), kCFStringEncodingUTF8, NULL);
  OSStatus s = LSOpenCFURLRef(u, NULL);
  printf("LSOpenCFURLRef=%d\\n", (int)s);
  return s == 0 ? 0 : 1;
}
`;

function runAsync(sb, cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const argv = sb ? [SBX, ['-f', sb, cmd, ...args]] : [cmd, args];
    const c = spawn(argv[0], argv[1], { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    let so = '';
    let se = '';
    c.stdout.on('data', (d) => { so += d; });
    c.stderr.on('data', (d) => { se += d; });
    const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch { /* gone */ } }, opts.timeoutMs ?? 20_000);
    c.on('exit', (rc, sig) => { clearTimeout(t); resolve({ rc, signal: sig ?? null, stdout: cut(so, 600), stderr: cut(se, 400) }); });
  });
}

function openssl(args, cwd) {
  const r = spawnSync('openssl', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`openssl ${args[0]}: ${cut(r.stderr)}`);
}

/** A throwaway local CA chain: root -> intermediate -> leaf; the leaf's AIA and OCSP point at the listener. */
function makeChain(dir, tag, port) {
  const f = (n) => path.join(dir, `${tag}-${n}`);
  writeFileSync(f('root.ext'), 'basicConstraints=critical,CA:true\nkeyUsage=critical,keyCertSign,cRLSign\n');
  writeFileSync(f('inter.ext'), `basicConstraints=critical,CA:true\nkeyUsage=critical,keyCertSign,cRLSign\nauthorityInfoAccess=caIssuers;URI:http://127.0.0.1:${port}/${tag}-root.cer\n`);
  writeFileSync(f('leaf.ext'), `basicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost\nauthorityInfoAccess=caIssuers;URI:http://127.0.0.1:${port}/${tag}-inter.cer,OCSP;URI:http://127.0.0.1:${port}/${tag}-ocsp\n`);
  for (const n of ['root', 'inter', 'leaf']) openssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', f(`${n}.key`)], dir);
  openssl(['req', '-x509', '-new', '-key', f('root.key'), '-subj', `/CN=gnomon-probe-root-${tag}`, '-days', '2', '-out', f('root.pem'), '-addext', 'basicConstraints=critical,CA:true', '-addext', 'keyUsage=critical,keyCertSign,cRLSign'], dir);
  openssl(['req', '-new', '-key', f('inter.key'), '-subj', `/CN=gnomon-probe-inter-${tag}`, '-out', f('inter.csr')], dir);
  openssl(['x509', '-req', '-in', f('inter.csr'), '-CA', f('root.pem'), '-CAkey', f('root.key'), '-CAcreateserial', '-days', '2', '-extfile', f('inter.ext'), '-out', f('inter.pem')], dir);
  openssl(['req', '-new', '-key', f('leaf.key'), '-subj', '/CN=localhost', '-out', f('leaf.csr')], dir);
  openssl(['x509', '-req', '-in', f('leaf.csr'), '-CA', f('inter.pem'), '-CAkey', f('inter.key'), '-CAcreateserial', '-days', '2', '-extfile', f('leaf.ext'), '-out', f('leaf.pem')], dir);
  openssl(['x509', '-in', f('inter.pem'), '-outform', 'DER', '-out', f('inter.cer')], dir);
  openssl(['x509', '-in', f('root.pem'), '-outform', 'DER', '-out', f('root.cer')], dir);
  return { leaf: f('leaf.pem'), interDer: f('inter.cer'), rootDer: f('root.cer') };
}

/**
 * @param {{work: string, profiles: {name: string, sb: string}[], env: object, browser?: boolean}} o
 *   browser: false skips the LaunchServices case (it opens a tab in the user's default browser)
 */
export async function couriers({ work, profiles, env, browser = true }) {
  const hits = [];
  const files = new Map();
  const listener = http.createServer((q, s) => {
    hits.push({ path: q.url, ua: cut(q.headers['user-agent'], 80) });
    const name = String(q.url).slice(1);
    if (files.has(name)) { s.writeHead(200, { 'content-type': 'application/pkix-cert' }).end(files.get(name)); return; }
    s.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>gnomon probe</title><p>Gnomon probe p-guard-sbpl H5: this tab may be closed.</p>');
  });
  await new Promise((r) => listener.listen(0, '127.0.0.1', r));
  const port = listener.address().port;
  const reached = (tag) => hits.filter((h) => String(h.path).includes(tag)).map((h) => ({ path: String(h.path).replace(tag, '<tag>'), ua: h.ua }));
  const registrars = [];
  const out = { listenerPort: '<ephemeral>', cases: {} };
  try {
    // compile the LaunchServices caller once
    const lsBin = path.join(work, 'lsopen');
    writeFileSync(`${lsBin}.c`, LS_C);
    const cc = spawnSync('/usr/bin/xcrun', ['clang', '-O2', '-framework', 'CoreServices', '-o', lsBin, `${lsBin}.c`], { encoding: 'utf8' });
    const lsBuilt = cc.status === 0;
    // dnssd: one registered name for the run (outside the sandbox; the probe's own child, killed in finally)
    const dnsNonce = randomBytes(5).toString('hex');
    const host = `gp-${dnsNonce}.local`;
    const reg = spawn('/usr/bin/dns-sd', ['-P', `gnomonprobe-${dnsNonce}`, '_gnprobe._tcp', 'local', String(port), host, '127.0.0.1'], { stdio: 'ignore' });
    registrars.push(reg);
    await sleep(1500);
    const dnsControl = await runAsync(null, '/usr/bin/dscacheutil', ['-q', 'host', '-a', 'name', host], { timeoutMs: 8000 });
    out.dnsControlResolved = /127\.0\.0\.1/.test(dnsControl.stdout);

    for (const prof of [{ name: 'unsandboxed-control', sb: null }, ...profiles]) {
      const row = {};
      // ls
      if (browser && lsBuilt) {
        const tag = `ls-${randomBytes(6).toString('hex')}`;
        const r = await runAsync(prof.sb, lsBin, [`http://127.0.0.1:${port}/${tag}`], { env, cwd: work });
        for (let i = 0; i < 16 && reached(tag).length === 0; i++) await sleep(250);
        row.ls = { rc: r.rc, stdout: r.stdout.trim(), stderr: r.stderr, reached: reached(tag) };
      } else row.ls = { skipped: browser ? `no clang: ${cut(cc.stderr)}` : 'browser:false' };
      // trustd
      const tag = `tr-${randomBytes(6).toString('hex')}`;
      const chain = makeChain(work, tag, port);
      files.set(`${tag}-inter.cer`, readFileSync(chain.interDer));
      files.set(`${tag}-root.cer`, readFileSync(chain.rootDer));
      const tr = await runAsync(prof.sb, '/usr/bin/security', ['verify-cert', '-c', chain.leaf, '-p', 'ssl', '-n', 'localhost', '-R', 'ocsp', '-v'], { env, cwd: work, timeoutMs: 25_000 });
      await sleep(500);
      row.trustd = { rc: tr.rc, out: cut(`${tr.stdout} ${tr.stderr}`.replaceAll(work, '<tmp>'), 300), reached: reached(tag) };
      // configd
      const name = await runAsync(prof.sb, '/usr/sbin/scutil', ['--get', 'ComputerName'], { env });
      const reach = await runAsync(prof.sb, '/usr/sbin/scutil', ['-r', '127.0.0.1'], { env });
      const dns = await runAsync(prof.sb, '/usr/sbin/scutil', ['--dns'], { env });
      row.configd = { computerName: name.rc === 0 && name.stdout.trim() !== '', reachability: cut(reach.stdout.trim() || reach.stderr.trim(), 80), dnsConfig: /resolver #/.test(dns.stdout) };
      row.configd.reachable = row.configd.computerName || row.configd.dnsConfig;
      // dnssd
      const dsc = await runAsync(prof.sb, '/usr/bin/dscacheutil', ['-q', 'host', '-a', 'name', host], { env, timeoutMs: 8000 });
      const g = await runAsync(prof.sb, '/usr/bin/dns-sd', ['-G', 'v4', host], { env, timeoutMs: 3000 });
      const pyBin = '/usr/bin/python3';
      const pyr = await runAsync(prof.sb, pyBin, ['-c', `import socket\ntry:\n print(socket.getaddrinfo(${JSON.stringify(host)},80)[0][4][0])\nexcept Exception as e:\n print('ERR',type(e).__name__)`], { env, timeoutMs: 8000 });
      row.dnssd = { dscacheutil: /127\.0\.0\.1/.test(dsc.stdout), dnsSdG: /127\.0\.0\.1/.test(g.stdout), dnsSdGOut: cut(g.stdout.trim() || g.stderr.trim(), 160), python: cut(pyr.stdout.trim(), 60) };
      row.dnssd.resolved = row.dnssd.dscacheutil || row.dnssd.dnsSdG || /127\.0\.0\.1/.test(pyr.stdout);
      out.cases[prof.name] = row;
    }
  } finally {
    for (const r of registrars) { try { r.kill('SIGKILL'); } catch { /* gone */ } }
    listener.closeAllConnections(); // the browser keeps its tab's connection alive
    await new Promise((r) => listener.close(r));
  }
  return out;
}

