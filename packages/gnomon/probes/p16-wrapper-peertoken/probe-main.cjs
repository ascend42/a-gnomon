// The probe SEA's main (the kernel stand-in, identifier gnomon.kernel.probe). Its stdin and stdout are the channel the
// app made (a socketpair). It reads ONE command line with readline, spawns the tool with stdio
// ['pipe','pipe','inherit', 0] (fd 3 = the channel, exactly as kernel/identity/helper.ts will in --wrapper mode), and
// writes ONE JSON reply line to stdout (the channel) or, with waitOrphan, to the command's `out` file after its parent
// has gone (claim e).
const fs = require('node:fs');
const readline = require('node:readline');
const { spawn } = require('node:child_process');

const kind = (fd) => {
  try {
    const s = fs.fstatSync(fd);
    return s.isSocket() ? 'socket' : s.isFIFO() ? 'fifo' : s.isFile() ? 'file' : s.isCharacterDevice() ? 'chr' : 'other';
  } catch (e) {
    return `error:${e.code}`;
  }
};
const self = () => ({ pid: process.pid, ppid: process.ppid, fd0: kind(0), fd1: kind(1) });
const rl = readline.createInterface({ input: process.stdin });
rl.once('line', async (line) => {
  rl.close();
  let cmd;
  try {
    cmd = JSON.parse(line);
  } catch {
    process.stdout.write(`${JSON.stringify({ sea: self(), error: 'bad command line' })}\n`);
    return;
  }
  if (cmd.waitOrphan) for (let i = 0; i < 50 && process.ppid !== 1; i++) await new Promise((r) => setTimeout(r, 100));
  const before = self();
  const c = spawn(cmd.tool, ['wrapper-check', cmd.requirement], { stdio: ['pipe', 'pipe', 'inherit', 0] });
  let out = '';
  c.stdout.setEncoding('utf8').on('data', (s) => (out += s));
  c.on('exit', (code) => {
    let tool = null;
    try {
      tool = JSON.parse(out.trim().split('\n').pop());
    } catch {
      tool = { ok: false, error: `tool exited ${code} with no JSON` };
    }
    const reply = `${JSON.stringify({ sea: before, readlineOverSocket: true, tool })}\n`;
    // exit once the reply is out: the channel (stdin) would otherwise keep the SEA alive and the app waits for it
    if (cmd.out) {
      fs.writeFileSync(cmd.out, reply);
      process.exit(0);
    } else process.stdout.write(reply, () => process.exit(0));
  });
});
