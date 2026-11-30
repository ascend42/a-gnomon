// p16-wrapper-peertoken: the probe APP (the Gnomon.app wrapper stand-in, identifier gnomon.wrapper.probe, never
// gnomon.wrapper). Mirrors gnomon-wrapper/src/kernel.rs after C1: the kernel channel is a UnixStream::pair(); one end
// is the child's stdin AND stdout, the app keeps the other, stderr is inherited.
//   wrapper-probe <sea> <tool> <requirement> [--orphan <outFile>]
// Sends ONE command line to the SEA over the channel and prints the SEA's one JSON reply line, with the app's pid.
// --orphan: the app exits right after sending (it never reads), so the SEA's parent becomes launchd (claim e); the SEA
// writes its reply to <outFile> instead.
// std only: `rustc -O wrapper-probe.rs` (no cargo, no crates).
use std::io::{BufRead, BufReader, Write};
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::process::{Command, Stdio};

fn esc(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    if a.len() < 3 {
        eprintln!("usage: wrapper-probe <sea> <tool> <requirement> [--orphan <outFile>]");
        std::process::exit(64);
    }
    let orphan = a.len() >= 5 && a[3] == "--orphan";
    let (mine, theirs) = UnixStream::pair().expect("socketpair");
    let theirs_out = theirs.try_clone().expect("dup");
    let mut child = Command::new(&a[0])
        .stdin(Stdio::from(OwnedFd::from(theirs)))
        .stdout(Stdio::from(OwnedFd::from(theirs_out)))
        .stderr(Stdio::inherit())
        .spawn()
        .expect("spawn sea");
    let mut w = mine.try_clone().expect("dup");
    let out_file = if orphan { format!(",\"out\":\"{}\",\"waitOrphan\":true", esc(&a[4])) } else { String::new() };
    writeln!(w, "{{\"tool\":\"{}\",\"requirement\":\"{}\"{}}}", esc(&a[1]), esc(&a[2]), out_file).expect("write");
    if orphan {
        println!("{{\"appPid\":{},\"seaPid\":{},\"orphaned\":true}}", std::process::id(), child.id());
        std::process::exit(0); // the SEA keeps running, reparented to launchd
    }
    let mut line = String::new();
    BufReader::new(mine).read_line(&mut line).expect("read");
    let _ = child.wait();
    println!("{{\"appPid\":{},\"seaPid\":{},\"reply\":{}}}", std::process::id(), child.id(), if line.trim().is_empty() { "null" } else { line.trim() });
}
