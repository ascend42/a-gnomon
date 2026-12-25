//! #gnomon-wrapper app: Gnomon.app (spec §11.1; M1.13, P8-D56). Double-click and
//! it runs:
//!   1. one window on the bundled status page ("starting the kernel");
//!   2. the kernel child `node --disable-sigusr1 <dist>/cli/gnomon.js up --wrapper` (kernel.rs:
//!      clean env, node + kernel tree re-hashed against the build-time pins), its
//!      stderr appended to ~/Library/Logs/Gnomon/kernel.log (0600);
//!   3. on the channel's `up`, a `launch` request; on the grant, the native
//!      preflight (loopback.rs: bundle pin, the wrapper's own hello + serverSig,
//!      served bytes) and ONLY THEN the move to `Kernel{port}` and the
//!      navigation to `http://127.0.0.1:<port>/#launch=<token>&k=<spki>`;
//!   4. any refusal (an unprovisioned home names `gnomon identity init`, a
//!      forged serverSig, a bundle mismatch, a kernel already running) leaves
//!      the window on the status page with the error — nothing else renders.
//! Closing the window HIDES it (the kernel and its sessions keep running);
//! clicking the Dock icon shows it again. Quit (Cmd-Q) sends `quit` to the
//! kernel, waits up to 10 s, then kills it. A second launch of the app is
//! focused by LaunchServices (one instance per bundle id). The token is
//! never logged: only `LaunchGrant::url()` holds it, and only `navigate` sees that.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::io::{BufReader, Write};
use std::path::PathBuf;
use std::os::unix::net::UnixStream;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use gnomon_wrapper::bundle::PIN;
use gnomon_wrapper::contract::{parse_line, raised_line, read_line_capped, ChannelLine, LineRead, RaiseLine, ShowLine, MAX_LINE};
use gnomon_wrapper::kernel::{check_trust_root, child_command, cli_command, close_channel, parse_cli, sea_child_command, sea_cli_command, spawn_on_channel, BUILD_MODE};
use gnomon_wrapper::loopback::{preflight, setup_preflight};
use gnomon_wrapper::nav::{navigation_allowed, Phase, APP_ORIGIN};
use gnomon_wrapper::session::{app_is_hidden, deminiaturize, front_plan, label_of, raise_script, show_action, unhide_app, wait_until_free, FrontStep, ShowAction, REPLACE_FREE_STEP, REPLACE_FREE_WAIT, SESSION_LABEL, SESSION_SIZE};
#[cfg(target_os = "macos")]
use gnomon_wrapper::session::order_front_without_key;
use gnomon_wrapper::surface::{IPC_DISABLED_SCRIPT, SURFACE_SCRIPT};
use serde_json::json;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};

struct Shared {
    phase: Mutex<Phase>,
    status: Mutex<serde_json::Value>,
    /// the wrapper's write clone of the socketpair channel (#wrapper-identity, spec §11.1)
    stdin: Mutex<Option<UnixStream>>,
    child: Mutex<Option<Child>>,
    quitting: AtomicBool,
    /// the kernel was stopped and the app may exit now
    stopped: AtomicBool,
    log: Mutex<Option<fs::File>>,
}

impl Shared {
    fn log(&self, line: &str) {
        if let Some(f) = self.log.lock().unwrap().as_mut() {
            let _ = writeln!(f, "[wrapper] {line}");
        }
    }
}

fn user_home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into()))
}

/// ~/Library/Logs/Gnomon/kernel.log (dir 0700, file 0600, append): the child's stderr + the wrapper's own lines.
fn open_log() -> Option<fs::File> {
    gnomon_wrapper::logfile::open_log_in(&user_home()).ok()
}

/// Put the window on the status page with `state` (and `detail`); never renders anything else.
fn show_status(app: &AppHandle, sh: &Shared, state: &str, detail: &str, error: bool) {
    let s = json!({ "state": state, "detail": detail, "error": error });
    *sh.status.lock().unwrap() = s.clone();
    sh.log(&format!("status: {state}"));
    let Some(w) = app.get_webview_window("main") else { return };
    let on_status = w.url().map(|u| navigation_allowed(u.as_str(), Phase::Status)).unwrap_or(false);
    *sh.phase.lock().unwrap() = Phase::Status;
    if on_status {
        let _ = w.eval(format!("window.gnomonStatusPending={s};window.gnomonStatus&&window.gnomonStatus({s});"));
    } else if let Ok(u) = Url::parse(&format!("{APP_ORIGIN}/index.html")) {
        let _ = w.navigate(u); // on_page_load replays the pending status
    }
}

fn send(sh: &Shared, cmd: &str) {
    if let Some(s) = sh.stdin.lock().unwrap().as_mut() {
        let _ = s.write_all(format!("{cmd}\n").as_bytes());
        let _ = s.flush();
    }
}

/// EOF on the kernel's stdin: a socket clone closes nothing while the reader's clone is open, so shut down the
/// write half (the kernel's EOF stop), then drop the writer.
fn close_stdin(sh: &Shared) {
    if let Some(s) = sh.stdin.lock().unwrap().take() {
        close_channel(&s);
    }
}

fn refusal_text(code: &str, reason: &str, message: &str, next: &[String]) -> (String, String) {
    // #setup-endpoint: a setup refusal is about setup, and the fix is the app's (never a terminal command)
    if code == "setup" {
        let head = match reason {
            "socket-closed" => "Gnomon setup was closed before it finished".to_string(),
            "token-expired" | "idle" => "Gnomon setup timed out".to_string(),
            "daemon-running" => "a Gnomon kernel is already running on this Mac".to_string(),
            _ => "Gnomon setup stopped".to_string(),
        };
        return (head, format!("{message}\n\nQuit and reopen Gnomon to start setup again. Cancelling setup is always safe."));
    }
    let head = match reason {
        "unprovisioned" => "Gnomon is not set up on this Mac yet".to_string(),
        "daemon-running" => "a Gnomon kernel is already running on this home".to_string(),
        "dev-home" => "this home is a DEV-ONLY home".to_string(),
        r => format!("the kernel did not start ({r})"),
    };
    let mut detail = message.to_string();
    for n in next {
        detail.push_str(&format!("\n\nnext: {n}"));
    }
    (head, detail)
}

fn start_kernel(app: AppHandle, sh: Arc<Shared>) {
    // Aegis C1: node and the kernel tree are re-hashed against the build's pins before EVERY spawn
    let t = match check_trust_root() {
        Ok(t) => t,
        // bundle (release): the signed app's own node or kernel changed; dev: the checkout moved on since the build
        Err(e) if BUILD_MODE == "bundle" => return show_status(&app, &sh, "Gnomon.app is incomplete or was modified", &e, true),
        Err(e) => return show_status(&app, &sh, "Gnomon.app was built against a different node or kernel", &e, true),
    };
    let (node, js) = (t.node.clone(), t.gnomon_js.clone());
    match &t.kernel {
        Some(k) => sh.log(&format!("[{BUILD_MODE}] signed kernel {} (sha256 equals the build pin); children's node {} (via {}); kernel tree equals the build pin", k.display(), node.display(), t.node_source)),
        None => sh.log(&format!("[{BUILD_MODE}] node {} (recorded {} via {}; sha256 equals the build pin); kernel {} (tree equals the build pin); no SEA kernel: guarded only", node.display(), t.node_recorded.display(), t.node_source, js.display())),
    }
    let env: Vec<(String, String)> = std::env::vars().collect();
    let stderr = sh.log.lock().unwrap().as_ref().and_then(|f| f.try_clone().ok()).map(Stdio::from).unwrap_or_else(Stdio::null);
    // #kernel-sea (TD-2026-10-29-746): the signed gnomon.kernel when the build pinned one, else node + script
    let (cmd, program) = match &t.kernel {
        Some(k) => (sea_child_command(k, &node, None, &env, stderr), k.clone()),
        None => (child_command(&node, &js, None, &env, stderr), node.clone()),
    };
    // #wrapper-identity (spec §11.1): the channel is a socketpair; the kernel's fd 0 and fd 1 are its one end
    let spawned = spawn_on_channel(cmd).and_then(|(c, s)| s.try_clone().map(|w| (c, s, w)));
    let (child, out, writer) = match spawned {
        Ok(x) => x,
        Err(e) => return show_status(&app, &sh, "the kernel did not start", &format!("{}: {e}", program.display()), true),
    };
    *sh.stdin.lock().unwrap() = Some(writer);
    *sh.child.lock().unwrap() = Some(child);
    let mut reader = BufReader::new(out);
    let mut buf = Vec::new();
    let (mut saw_up, mut saw_terminal) = (false, false);
    loop {
        match read_line_capped(&mut reader, &mut buf) {
            Ok(LineRead::Line) => {}
            Ok(LineRead::TooLong) => {
                sh.log(&format!("ignored a channel line over {MAX_LINE} bytes"));
                continue;
            }
            Ok(LineRead::Eof) | Err(_) => break,
        }
        let line = String::from_utf8_lossy(&buf).to_string();
        match parse_line(&line) {
            Ok(ChannelLine::Up) => {
                saw_up = true;
                show_status(&app, &sh, "verifying the kernel", "", false);
                send(&sh, "launch");
            }
            Ok(ChannelLine::Setup(g)) => match setup_preflight(g.port, &g.setup_public_key, &g.bundle_hash, PIN) {
                Ok(()) => {
                    sh.log(&format!("setup preflight ok on port {}: hello serverSig verified against the channel setup key; the served bundle equals the compiled pin", g.port));
                    *sh.phase.lock().unwrap() = Phase::Setup { port: g.port };
                    if let (Some(w), Ok(u)) = (app.get_webview_window("main"), Url::parse(&g.url())) {
                        let _ = w.navigate(u);
                    }
                }
                Err(e) => show_status(&app, &sh, "Gnomon refused to open the setup page", &e.to_string(), true),
            },
            Ok(ChannelLine::Launch(g)) => match preflight(g.port, &g.kernel_public_key, &g.bundle_hash, PIN) {
                Ok(()) => {
                    sh.log(&format!("preflight ok on port {}: hello serverSig verified against the channel key; channel bundleHash equals the compiled pin; the served files re-hash to it", g.port));
                    *sh.phase.lock().unwrap() = Phase::Kernel { port: g.port };
                    if let (Some(w), Ok(u)) = (app.get_webview_window("main"), Url::parse(&g.url())) {
                        let _ = w.navigate(u);
                    }
                }
                Err(e) => show_status(&app, &sh, "Gnomon refused to open the page", &e.to_string(), true),
            },
            Ok(ChannelLine::LaunchFailed { message }) => show_status(&app, &sh, "the kernel could not open its GUI endpoint", &message, true),
            Ok(ChannelLine::Show(s)) => show_session(&app, &sh, s),
            Ok(ChannelLine::Raise(r)) => raise_window(&app, &sh, r),
            Ok(ChannelLine::Refused { code, reason, message, next }) => {
                saw_terminal = true;
                let (h, d) = refusal_text(&code, &reason, &message, &next);
                show_status(&app, &sh, &h, &d, true);
            }
            Ok(ChannelLine::Down { reason }) => {
                saw_terminal = true;
                if !sh.quitting.load(Ordering::SeqCst) {
                    show_status(&app, &sh, "the kernel stopped", &format!("reason: {reason}\n\nQuit and reopen Gnomon to start it again (a stopped kernel is not restarted in place)."), true);
                }
            }
            Err(why) => sh.log(&format!("ignored a channel line: {why}")),
        }
    }
    // stdout hit EOF: the kernel page is dead from this moment, so the origin lock closes NOW
    *sh.phase.lock().unwrap() = Phase::Status;
    // the small session window belongs to this kernel run only: its page is dead with the kernel
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = h.get_webview_window(SESSION_LABEL) {
            let _ = w.destroy();
        }
    });
    // the Child leaves the mutex before wait(): stop_kernel never blocks on a lock held across a wait
    let child = sh.child.lock().unwrap().take();
    let status = child.map(|mut c| c.wait().map(|s| s.to_string()).unwrap_or_else(|e| e.to_string()));
    let status = status.unwrap_or_else(|| "stopped by the app".into());
    sh.log(&format!("kernel channel closed ({status})"));
    if !sh.quitting.load(Ordering::SeqCst) && !saw_terminal {
        let head = if saw_up { "the kernel exited unexpectedly" } else { "the kernel exited before starting" };
        show_status(&app, &sh, head, &format!("exit: {status}\n\nSee ~/Library/Logs/Gnomon/kernel.log. Quit and reopen Gnomon to start it again."), true);
    }
}

/// Build the small session window: hidden, never key, on the kernel origin the grant named. Its navigation is the
/// same origin lock as the main window's kernel phase, and its popups are denied. Closing it hides it (screen F:
/// closing changes nothing). Called from the channel reader's thread; Tauri runs the build on the main thread.
fn build_session_window(app: &AppHandle, url: Url, port: u16) -> tauri::Result<()> {
    let w = WebviewWindowBuilder::new(app, SESSION_LABEL, WebviewUrl::External(url))
        .title("Gnomon")
        .inner_size(SESSION_SIZE.0, SESSION_SIZE.1)
        .visible(false)
        .focused(false)
        .initialization_script(SURFACE_SCRIPT)
        .devtools(cfg!(debug_assertions))
        .on_navigation(move |u| navigation_allowed(u.as_str(), Phase::Kernel { port }))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    let hide = w.clone();
    w.on_window_event(move |e| {
        if let WindowEvent::CloseRequested { api, .. } = e {
            api.prevent_close();
            let _ = hide.hide();
        }
    });
    Ok(())
}

/// design 4b, one `show` line from the kernel. The decision is `show_action`: a window that is open and has a connected
/// page is never navigated (the page gets the show on its own socket and answers `in-use` or `shown` itself). The kernel
/// sends a launch only when the small window has no live page, so a launch for an open window replaces its page: the old
/// window is destroyed, its label is waited for (bounded), and it is built again hidden on the grant after the same native
/// preflight as the main window. A missing
/// small window is built the same way; anything else is logged and left to the kernel's no-window wait. Building a window
/// does not raise it: only a `raise` line does.
fn show_session(app: &AppHandle, sh: &Shared, s: ShowLine) {
    let open = app.get_webview_window(SESSION_LABEL).is_some();
    match show_action(s.window, open, s.launch.is_some()) {
        ShowAction::Reuse => sh.log(&format!("show {}: window in place, the page answers", label_of(s.window))),
        ShowAction::Refuse(why) => sh.log(&format!("show refused: {why}")),
        ShowAction::Create | ShowAction::Replace => {
            let Some(g) = s.launch else { return };
            if let Err(e) = preflight(g.port, &g.kernel_public_key, &g.bundle_hash, PIN) {
                return sh.log(&format!("show refused: the session window's preflight failed: {e}"));
            }
            let Ok(url) = Url::parse(&g.url_session(&s.hsid)) else { return sh.log("show refused: the session URL did not parse") };
            // a replaced window's page is gone (the kernel saw no live page): it is destroyed before its label is built again.
            // Tauri only queues the close, and the label is freed when the main loop runs it, so the build waits for that,
            // bounded; this runs on the channel reader's thread, never on the UI thread (Aegis L6, review S2)
            let replaced = if open {
                match app.get_webview_window(SESSION_LABEL).map(|w| w.destroy()) {
                    Some(Ok(())) => {
                        if !wait_until_free(|| app.get_webview_window(SESSION_LABEL).is_some(), REPLACE_FREE_WAIT, REPLACE_FREE_STEP) {
                            // the old window is still there: the kernel is told it is not open, so its show ends at once
                            send(sh, r#"{"v":1,"t":"window","window":"small","open":false}"#);
                            return sh.log("show refused: the session window did not close in time for its replacement");
                        }
                        true
                    }
                    Some(Err(e)) => return sh.log(&format!("show refused: the session window did not close for its replacement: {e}")),
                    None => false,
                }
            } else {
                false
            };
            match build_session_window(app, url, g.port) {
                Ok(()) => {
                    sh.log(&format!("session window {} on port {} (hidden; raised by the kernel only)", if replaced { "replaced" } else { "built" }, g.port));
                    send(sh, r#"{"v":1,"t":"window","window":"small","open":true}"#);
                }
                Err(e) => {
                    // the window is gone now: the kernel is told it is closed, so its next show launches it again
                    if replaced {
                        send(sh, r#"{"v":1,"t":"window","window":"small","open":false}"#);
                    }
                    sh.log(&format!("show refused: the session window did not build: {e}"));
                }
            }
        }
    }
}

/// design 4b, one `raise` line from the kernel: the kernel has the page's answer (`shown`, or an open-main press) and
/// brings the named window in front. ORDER: the page's hook (`gnomonRaised`) runs FIRST, so its press guard is started
/// before the window can take a press; only then is the window fronted (session.rs `front_plan`). A guard with no raise
/// is harmless. A window that is not built is dropped, and a raise that fails is logged here; either way the kernel gets
/// its `raised` answer (ok false unless the window came forward).
fn raise_window(app: &AppHandle, sh: &Arc<Shared>, r: RaiseLine) {
    let label = label_of(r.window);
    let script = raise_script(&r);
    let keyboard = r.keyboard;
    let window = r.window;
    let show_id = r.show_id.clone();
    let h = app.clone();
    let log_sh = sh.clone();
    let answer_sh = sh.clone();
    let answer_id = show_id.clone();
    // Aegis rule 10: every raise is answered on the channel, `raised` ok true only when the window came forward. A raise
    // that never reaches the main thread is answered false here; the kernel's own wait covers the rest.
    let queued = app.run_on_main_thread(move || {
        let ok = match h.get_webview_window(label) {
            None => {
                log_sh.log(&format!("raise {label} dropped: that window is not built"));
                false
            }
            Some(w) => {
                let _ = w.eval(script);
                match front_window(&w, keyboard) {
                    Ok(()) => true,
                    Err(e) => {
                        log_sh.log(&format!("raise {label} failed: {e}"));
                        false
                    }
                }
            }
        };
        // the answer is written off the UI thread: a kernel that stopped reading must not freeze the window (review minor)
        let line = raised_line(window, show_id.as_deref(), ok);
        let answer = log_sh.clone();
        std::thread::spawn(move || send(&answer, &line));
    });
    if queued.is_err() {
        send(&answer_sh, &raised_line(window, answer_id.as_deref(), false));
    }
}

/// Bring a window forward by the plan (`front_plan`): each step is one native call, and the first failing step is
/// the error. Without keyboard nothing activates; the app in use keeps the keyboard.
fn front_window(w: &tauri::WebviewWindow, keyboard: bool) -> Result<(), String> {
    let minimised = w.is_minimized().map_err(|e| e.to_string())?;
    let hidden = app_is_hidden();
    for step in front_plan(keyboard, minimised, hidden) {
        match step {
            FrontStep::UnhideAppWithoutActivation => unhide_app(false)?,
            FrontStep::UnhideApp => unhide_app(true)?,
            FrontStep::Deminiaturize => deminiaturize(w)?,
            FrontStep::Unminimise => w.unminimize().map_err(|e| e.to_string())?,
            FrontStep::OrderFrontRegardless => {
                #[cfg(target_os = "macos")]
                order_front_without_key(w)?;
                #[cfg(not(target_os = "macos"))]
                w.show().map_err(|e| e.to_string())?;
            }
            FrontStep::Show => w.show().map_err(|e| e.to_string())?,
            FrontStep::Focus => w.set_focus().map_err(|e| e.to_string())?,
        }
    }
    Ok(())
}

/// Cmd-Q, OFF the event loop: `quit` on the channel, close stdin (EOF also quits),
/// poll try_wait for up to 10 s, then kill. The Child is taken out of the mutex first.
fn stop_kernel(sh: &Shared) {
    send(sh, "quit");
    close_stdin(sh);
    let child = sh.child.lock().unwrap().take();
    let Some(mut c) = child else {
        sh.log("kernel already gone");
        return;
    };
    let end = Instant::now() + Duration::from_secs(10);
    while Instant::now() < end {
        if let Ok(Some(s)) = c.try_wait() {
            sh.log(&format!("kernel stopped ({s})"));
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = c.kill();
    let _ = c.wait();
    sh.log("kernel killed after 10 s");
}

/// The `--cli` path: refuse (exit 64 usage, 69 trust root) or exec the kernel CLI.
fn run_cli(cli: Result<Vec<String>, String>) -> i32 {
    let args = match cli {
        Ok(a) => a,
        Err(e) => {
            eprintln!("gnomon: {e}");
            return 64;
        }
    };
    let t = match check_trust_root() {
        Ok(t) => t,
        Err(e) => {
            eprintln!("gnomon: {e}");
            return 69;
        }
    };
    let env: Vec<(String, String)> = std::env::vars().collect();
    let (mut cmd, program) = match &t.kernel {
        Some(k) => (sea_cli_command(k, &t.node, &args, &env), k.clone()),
        None => (cli_command(&t.node, &t.gnomon_js, &args, &env), t.node.clone()),
    };
    let e = std::os::unix::process::CommandExt::exec(&mut cmd);
    eprintln!("gnomon: could not start the kernel CLI ({}): {e}", program.display());
    70
}

fn main() {
    // release-darwin.mjs asks the BUILT binary which mode it was compiled in, before signing (Aegis M2 high 2):
    // `bundle` or `dev` on stdout, then exit, before any window or kernel exists
    if std::env::args().nth(1).as_deref() == Some("--build-mode") {
        println!("{BUILD_MODE}");
        return;
    }
    // `gnomon-wrapper --cli -- <args>` (8.0 M4, Aegis M4 high 1): paradigm's `gnomon <verb>` runs the kernel CLI
    // THROUGH this binary, so the terminal has the same trust root as the window: the compiled node + kernel hashes,
    // the node's designated requirement, no symlink or hard link, and the env scrub; then exec (stdio, signals and the
    // exit code are the kernel's own). No window, no Tauri.
    let argv: Vec<String> = std::env::args().collect();
    if let Some(cli) = parse_cli(&argv) {
        std::process::exit(run_cli(cli));
    }
    let sh = Arc::new(Shared { phase: Mutex::new(Phase::Status), status: Mutex::new(json!({ "state": "starting the kernel" })), stdin: Mutex::new(None), child: Mutex::new(None), quitting: AtomicBool::new(false), stopped: AtomicBool::new(false), log: Mutex::new(open_log()) });
    let setup_sh = sh.clone();
    let app = tauri::Builder::default()
        .invoke_system(IPC_DISABLED_SCRIPT)
        .setup(move |app| {
            let nav_sh = setup_sh.clone();
            let load_sh = setup_sh.clone();
            let close_sh = setup_sh.clone();
            let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Gnomon")
                .inner_size(1200.0, 800.0)
                .min_inner_size(640.0, 400.0)
                .initialization_script(SURFACE_SCRIPT)
                .devtools(cfg!(debug_assertions))
                .on_navigation(move |url| {
                    let ok = navigation_allowed(url.as_str(), *nav_sh.phase.lock().unwrap());
                    if !ok {
                        nav_sh.log(&format!("blocked a navigation to {}://{}", url.scheme(), url.host_str().unwrap_or("")));
                    }
                    ok
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_page_load(move |wv, p| {
                    if p.event() == PageLoadEvent::Finished && navigation_allowed(p.url().as_str(), Phase::Status) {
                        let s = load_sh.status.lock().unwrap().clone();
                        let _ = wv.eval(format!("window.gnomonStatusPending={s};window.gnomonStatus&&window.gnomonStatus({s});"));
                    }
                })
                .build()?;
            // closing the window hides it: the kernel and every session keep running (§11.1, G-GUI-05)
            let hide = w.clone();
            w.on_window_event(move |e| {
                if let WindowEvent::CloseRequested { api, .. } = e {
                    api.prevent_close();
                    let _ = hide.hide();
                    close_sh.log("window closed: hidden, kernel kept running");
                }
            });
            let h = app.handle().clone();
            let ksh = setup_sh.clone();
            std::thread::spawn(move || start_kernel(h, ksh));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("gnomon-wrapper: the app did not start");
    let run_sh = sh.clone();
    app.run(move |app, e| match e {
        RunEvent::Reopen { .. } => {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.set_focus();
            }
        }
        // Cmd-Q: hold the exit, stop the kernel on a worker thread (the event loop never waits), then exit
        RunEvent::ExitRequested { api, .. } => {
            if run_sh.stopped.load(Ordering::SeqCst) {
                return;
            }
            api.prevent_exit();
            if !run_sh.quitting.swap(true, Ordering::SeqCst) {
                let (h, s) = (app.clone(), run_sh.clone());
                std::thread::spawn(move || {
                    stop_kernel(&s);
                    s.stopped.store(true, Ordering::SeqCst);
                    h.exit(0);
                });
            }
        }
        // an exit that skipped ExitRequested: never leave the child behind (EOF on its stdin also stops it)
        RunEvent::Exit => {
            if !run_sh.stopped.load(Ordering::SeqCst) {
                close_stdin(&run_sh);
                if let Some(mut c) = run_sh.child.lock().unwrap().take() {
                    let _ = c.kill();
                }
            }
        }
        _ => {}
    });
}


#[cfg(test)]
mod setup_copy_tests {
    use super::refusal_text;

    #[test]
    fn a_setup_refusal_is_setup_specific_and_names_no_terminal_command() {
        let (h, d) = refusal_text("setup", "socket-closed", "the setup page closed", &["gnomon setup".into()]);
        assert_eq!(h, "Gnomon setup was closed before it finished");
        assert!(d.contains("Quit and reopen Gnomon") && !d.contains("Terminal") && !d.contains("gnomon setup") && !d.contains("kernel did not start"));
        let (h2, d2) = refusal_text("up", "unprovisioned", "no home", &[]);
        assert_eq!(h2, "Gnomon is not set up on this Mac yet");
        assert!(!d2.contains("In Terminal"));
    }
}
