//! #gnomon-wrapper launch channel, wrapper side (`gnomon-wrapper-channel:v1`; the
//! child side is packages/gnomon/src/cli/launch-tty.ts serveWrapperChannel).
//! The kernel child writes one JSON object per line on its stdout pipe; the
//! wrapper writes `launch` / `quit` lines on its stdin. Every field of a
//! `launch` line is validated before use; a malformed line is refused, never
//! "best effort". [`LaunchGrant`]'s Debug never prints the token or the key.
use serde_json::Value;

/// The launch look hint (spec §11.2 rule 2): the stored theme of the device, for the page's first frame. A closed
/// set; the received string is compared and dropped, never carried.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Look {
    Day,
    Night,
}

impl Look {
    /// The ONLY text a look adds to the page URL (static, never the received string).
    fn fragment(self) -> &'static str {
        match self {
            Look::Day => "&look=day",
            Look::Night => "&look=night",
        }
    }
}

pub struct LaunchGrant {
    pub port: u16,
    pub launch_token: String,
    pub kernel_public_key: String,
    pub bundle_hash: String,
    /// absent on a line from a kernel that sends no hint (an older kernel, or a device with no day/night theme)
    pub look: Option<Look>,
}

impl std::fmt::Debug for LaunchGrant {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LaunchGrant").field("port", &self.port).field("launch_token", &"<redacted>").field("kernel_public_key", &"<redacted>").field("bundle_hash", &self.bundle_hash).field("look", &self.look).finish()
    }
}

impl LaunchGrant {
    /// The page URL (§11.2 rule 2): `http://127.0.0.1:<port>/#launch=<token>&k=<spki>[&look=day|night]`. The look is
    /// the last key here (a `cwd` would follow it) and comes from a static table.
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/#launch={}&k={}{}", self.port, self.launch_token, self.kernel_public_key, self.look.map_or("", Look::fragment))
    }

    /// The small session window's page URL (design 4b): the same grant, then `window=session` and the session's
    /// `hsid`, both from this file's closed forms (the hsid was checked by [`hsid_ok`] when the line was parsed).
    pub fn url_session(&self, hsid: &str) -> String {
        format!("{}&window=session&hsid={}", self.url(), hsid)
    }
}

/// #setup-endpoint grant (`{t:'setup',port,setupToken,setupPublicKey,bundleHash,expiresAt}`): ^setup-token is
/// single use, 60 s; Debug never prints the token or the key.
pub struct SetupGrant {
    pub port: u16,
    pub setup_token: String,
    pub setup_public_key: String,
    pub bundle_hash: String,
}

impl std::fmt::Debug for SetupGrant {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SetupGrant").field("port", &self.port).field("setup_token", &"<redacted>").field("setup_public_key", &"<redacted>").field("bundle_hash", &self.bundle_hash).finish()
    }
}

impl SetupGrant {
    /// The setup page URL (§11.2 rule 11): `http://127.0.0.1:<port>/#setup=<token>&k=<spki>`.
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/#setup={}&k={}", self.port, self.setup_token, self.setup_public_key)
    }
}

/// The windows an app's show or raise may name (the kernel's closed set): `small` is the session window (design 4b),
/// `main` is Gnomon's own window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppWindow {
    Small,
    Main,
}

/// `{t:'show', window, showId, hsid, keyboard, launch?}`: the kernel asks for one session to be shown. The launch
/// fields are present only when the small window is not open yet (the wrapper said `open:false`); they are the same
/// grant as `launch`. Debug carries the redacted grant only.
#[derive(Debug)]
pub struct ShowLine {
    pub window: AppWindow,
    pub show_id: String,
    pub hsid: String,
    pub keyboard: bool,
    pub launch: Option<LaunchGrant>,
}

/// `{t:'raise', window, keyboard, showId?}`: the kernel has the page's answer (`shown`, or the open-main press) and
/// lets the wrapper bring the window to the front. `showId` is required for the small window; `keyboard` says whether
/// the window may take the keyboard (false by default; an open-main press is a press in Gnomon, so the kernel sends true).
#[derive(Debug, PartialEq, Eq)]
pub struct RaiseLine {
    pub window: AppWindow,
    pub keyboard: bool,
    pub show_id: Option<String>,
}

/// `{v:1, t:'raised', window, showId?, ok}`: the wrapper's answer to one `raise` (design 4b, Aegis rule 10). The small
/// window's raise always names its show; the main window's names one only when its raise did. `ok` is true only when
/// the window was brought forward; a window that is not built, or a raise that fails, answers false. Built with
/// serde_json, so no text of the kernel's can reach the line.
pub fn raised_line(window: AppWindow, show_id: Option<&str>, ok: bool) -> String {
    let window = match window {
        AppWindow::Small => "small",
        AppWindow::Main => "main",
    };
    let mut line = serde_json::json!({ "v": 1, "t": "raised", "window": window, "ok": ok });
    if let Some(id) = show_id {
        line["showId"] = serde_json::Value::String(id.to_string());
    }
    line.to_string()
}

#[derive(Debug)]
pub enum ChannelLine {
    Up,
    Setup(SetupGrant),
    Launch(LaunchGrant),
    LaunchFailed { message: String },
    Refused { code: String, reason: String, message: String, next: Vec<String> },
    Down { reason: String },
    Show(ShowLine),
    Raise(RaiseLine),
}

fn b64url(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn bundle_hash(s: &str) -> bool {
    s.len() == 71 && s.starts_with("sha256:") && s[7..].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// A ULID (the contract's ULID_PATTERN: uppercase Crockford base32, first character 0 to 7).
fn ulid_ok(s: &str) -> bool {
    s.len() == 26 && s.as_bytes()[0].is_ascii_digit() && s.as_bytes()[0] <= b'7' && s.bytes().all(|b| b.is_ascii_digit() || (b.is_ascii_uppercase() && !matches!(b, b'I' | b'L' | b'O' | b'U')))
}

/// An hsid (the contract's HSID_PATTERN): `hsid:v1:<ULID>` or `hsid:v1d:<26 Crockford characters>`. Nothing else
/// can reach a page URL.
pub fn hsid_ok(s: &str) -> bool {
    if let Some(body) = s.strip_prefix("hsid:v1:") {
        return ulid_ok(body);
    }
    if let Some(body) = s.strip_prefix("hsid:v1d:") {
        return body.len() == 26 && body.bytes().all(|b| b.is_ascii_digit() || (b.is_ascii_uppercase() && !matches!(b, b'I' | b'L' | b'O' | b'U')));
    }
    false
}

fn text(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").chars().take(4000).collect()
}

fn app_window(v: &Value) -> Option<AppWindow> {
    match v.get("window").and_then(Value::as_str) {
        Some("small") => Some(AppWindow::Small),
        Some("main") => Some(AppWindow::Main),
        _ => None,
    }
}

/// The launch fields of a `launch` line (also carried by a `show` line that opens the small window). `what` names the
/// line in the refusal. A PRESENT look that is not one of the two strings refuses the line.
fn launch_fields(v: &Value, what: &'static str) -> Result<LaunchGrant, &'static str> {
    let port = v.get("port").and_then(Value::as_u64).filter(|p| (1..=65535).contains(p)).ok_or(if what == "launch line" { "launch line: bad port" } else { "show line: bad port" })? as u16;
    let launch_token = v.get("launchToken").and_then(Value::as_str).filter(|s| b64url(s, 128)).ok_or(if what == "launch line" { "launch line: bad launchToken" } else { "show line: bad launchToken" })?.to_string();
    let kernel_public_key = v.get("kernelPublicKey").and_then(Value::as_str).filter(|s| b64url(s, 256)).ok_or(if what == "launch line" { "launch line: bad kernelPublicKey" } else { "show line: bad kernelPublicKey" })?.to_string();
    let bundle_hash = v.get("bundleHash").and_then(Value::as_str).filter(|s| bundle_hash(s)).ok_or(if what == "launch line" { "launch line: bad bundleHash" } else { "show line: bad bundleHash" })?.to_string();
    // optional (an older kernel sends none); a PRESENT value that is not one of the two strings refuses the line
    let look = match v.get("look") {
        None => None,
        Some(l) => Some(match l.as_str() {
            Some("day") => Look::Day,
            Some("night") => Look::Night,
            _ => return Err(if what == "launch line" { "launch line: bad look" } else { "show line: bad look" }),
        }),
    };
    Ok(LaunchGrant { port, launch_token, kernel_public_key, bundle_hash, look })
}

/// Parse one channel line. `Err` carries a reason that never includes the line itself.
pub fn parse_line(line: &str) -> Result<ChannelLine, &'static str> {
    if line.len() > 64 * 1024 {
        return Err("channel line too long");
    }
    let v: Value = serde_json::from_str(line).map_err(|_| "channel line is not JSON")?;
    if v.get("v").and_then(Value::as_u64) != Some(1) {
        return Err("not a gnomon-wrapper-channel:v1 line");
    }
    match v.get("t").and_then(Value::as_str) {
        Some("up") => Ok(ChannelLine::Up),
        Some("launch") => Ok(ChannelLine::Launch(launch_fields(&v, "launch line")?)),
        Some("show") => {
            let window = app_window(&v).ok_or("show line: bad window")?;
            let show_id = v.get("showId").and_then(Value::as_str).filter(|s| ulid_ok(s)).ok_or("show line: bad showId")?.to_string();
            let hsid = v.get("hsid").and_then(Value::as_str).filter(|s| hsid_ok(s)).ok_or("show line: bad hsid")?.to_string();
            let keyboard = v.get("keyboard").and_then(Value::as_bool).ok_or("show line: bad keyboard")?;
            // the launch fields come only with a small window that is not open; the main window never takes them
            let launch = match (window, v.get("launchToken").is_some()) {
                (AppWindow::Main, true) => return Err("show line: the main window takes no launch"),
                (AppWindow::Main, false) => None,
                (AppWindow::Small, false) => None,
                (AppWindow::Small, true) => Some(launch_fields(&v, "show line")?),
            };
            Ok(ChannelLine::Show(ShowLine { window, show_id, hsid, keyboard, launch }))
        }
        Some("raise") => {
            let window = app_window(&v).ok_or("raise line: bad window")?;
            let keyboard = v.get("keyboard").and_then(Value::as_bool).ok_or("raise line: bad keyboard")?;
            let show_id = match v.get("showId") {
                None => None,
                Some(x) => Some(x.as_str().filter(|s| ulid_ok(s)).ok_or("raise line: bad showId")?.to_string()),
            };
            if window == AppWindow::Small && show_id.is_none() {
                return Err("raise line: the small window names its show");
            }
            Ok(ChannelLine::Raise(RaiseLine { window, keyboard, show_id }))
        }
        Some("setup") => {
            let port = v.get("port").and_then(Value::as_u64).filter(|p| (1..=65535).contains(p)).ok_or("setup line: bad port")? as u16;
            let setup_token = v.get("setupToken").and_then(Value::as_str).filter(|s| s.len() == 43 && b64url(s, 43)).ok_or("setup line: bad setupToken")?.to_string();
            let setup_public_key = v.get("setupPublicKey").and_then(Value::as_str).filter(|s| b64url(s, 256)).ok_or("setup line: bad setupPublicKey")?.to_string();
            let bundle_hash = v.get("bundleHash").and_then(Value::as_str).filter(|s| bundle_hash(s)).ok_or("setup line: bad bundleHash")?.to_string();
            Ok(ChannelLine::Setup(SetupGrant { port, setup_token, setup_public_key, bundle_hash }))
        }
        Some("launch-failed") => Ok(ChannelLine::LaunchFailed { message: text(&v, "message") }),
        Some("refused") => Ok(ChannelLine::Refused {
            code: text(&v, "code"),
            reason: text(&v, "reason"),
            message: text(&v, "message"),
            next: v.get("next").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).take(8).map(|s| s.chars().take(400).collect()).collect()).unwrap_or_default(),
        }),
        Some("down") => Ok(ChannelLine::Down { reason: text(&v, "reason") }),
        _ => Err("unknown channel line"),
    }
}

/// The channel's line cap, enforced at READ time (never buffer more than this per line).
pub const MAX_LINE: usize = 64 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum LineRead {
    /// one line (without its newline) in the buffer
    Line,
    /// a line longer than MAX_LINE: it was read and discarded up to its newline, never buffered whole
    TooLong,
    Eof,
}

/// Read one channel line into `buf`, holding at most MAX_LINE + 1 bytes of it.
pub fn read_line_capped<R: std::io::BufRead>(r: &mut R, buf: &mut Vec<u8>) -> std::io::Result<LineRead> {
    use std::io::{BufRead, Read};
    buf.clear();
    let n = r.by_ref().take(MAX_LINE as u64 + 1).read_until(b'\n', buf)?;
    if n == 0 {
        return Ok(LineRead::Eof);
    }
    if buf.last() == Some(&b'\n') {
        buf.pop();
        return Ok(LineRead::Line);
    }
    if buf.len() <= MAX_LINE {
        return Ok(LineRead::Line); // the last line, without a newline, before EOF
    }
    // over the cap: drain the rest of this line in bounded chunks
    loop {
        buf.clear();
        let n = r.by_ref().take(MAX_LINE as u64).read_until(b'\n', buf)?;
        if n == 0 || buf.last() == Some(&b'\n') {
            buf.clear();
            return Ok(LineRead::TooLong);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn falsifier_the_line_cap_holds_at_read_time() {
        let long = "x".repeat(MAX_LINE * 3);
        let input = format!("{{\"v\":1,\"t\":\"up\"}}\n{long}\n{{\"v\":1,\"t\":\"down\",\"reason\":\"signal\"}}\nlast");
        let mut r = std::io::BufReader::with_capacity(4096, input.as_bytes());
        let mut buf = Vec::new();
        assert_eq!(read_line_capped(&mut r, &mut buf).unwrap(), LineRead::Line);
        assert!(matches!(parse_line(std::str::from_utf8(&buf).unwrap()), Ok(ChannelLine::Up)));
        assert_eq!(read_line_capped(&mut r, &mut buf).unwrap(), LineRead::TooLong);
        assert!(buf.capacity() <= 2 * (MAX_LINE + 1), "never buffered the whole long line ({})", buf.capacity());
        assert_eq!(read_line_capped(&mut r, &mut buf).unwrap(), LineRead::Line);
        assert!(matches!(parse_line(std::str::from_utf8(&buf).unwrap()), Ok(ChannelLine::Down { .. })));
        assert_eq!(read_line_capped(&mut r, &mut buf).unwrap(), LineRead::Line);
        assert_eq!(buf, b"last");
        assert_eq!(read_line_capped(&mut r, &mut buf).unwrap(), LineRead::Eof);
    }

    const TOKEN: &str = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
    const KEY: &str = "MCowBQYDK2VwAyEA2iiIlCdozFI1zJMqG5gn-VReZQ3719iZCHBH73JgxYU";

    fn launch(extra: &str) -> String {
        format!(r#"{{"v":1,"t":"launch","port":4321,"launchToken":"{TOKEN}","kernelPublicKey":"{KEY}","bundleHash":"sha256:{}","expiresAt":1{extra}}}"#, "a".repeat(64))
    }

    #[test]
    fn a_launch_line_parses_and_debug_redacts_the_secrets() {
        let ChannelLine::Launch(g) = parse_line(&launch("")).unwrap() else { panic!("not a launch") };
        assert_eq!(g.port, 4321);
        assert_eq!(g.url(), format!("http://127.0.0.1:4321/#launch={TOKEN}&k={KEY}"));
        let dbg = format!("{g:?}");
        assert!(!dbg.contains(TOKEN) && !dbg.contains(KEY), "{dbg}");
        assert!(!format!("{:?}", ChannelLine::Launch(g)).contains(TOKEN));
    }

    #[test]
    fn the_look_hint_is_optional_and_the_url_carries_it_from_a_static_table() {
        let base = format!("http://127.0.0.1:4321/#launch={TOKEN}&k={KEY}");
        for (extra, look, url) in [("", None, base.clone()), (r#","look":"day""#, Some(Look::Day), format!("{base}&look=day")), (r#","look":"night""#, Some(Look::Night), format!("{base}&look=night"))] {
            let ChannelLine::Launch(g) = parse_line(&launch(extra)).unwrap() else { panic!("not a launch") };
            assert_eq!(g.look, look, "{extra}");
            assert_eq!(g.url(), url, "{extra}");
        }
    }

    #[test]
    fn falsifier_a_look_outside_the_closed_set_refuses_the_line() {
        for extra in [r#","look":"x""#, r#","look":1"#, r#","look":"""#, r#","look":"Day""#, r#","look":"day ""#, r#","look":"day&cwd=L2V0Yw""#, r#","look":null"#, r#","look":true"#, r#","look":["day"]"#, r#","look":{"v":"day"}"#] {
            let r = parse_line(&launch(extra));
            assert_eq!(r.err(), Some("launch line: bad look"), "{extra}");
        }
    }

    #[test]
    fn falsifier_malformed_launch_lines_are_refused() {
        for bad in [
            launch("").replace("4321", "0"),
            launch("").replace("4321", "70000"),
            launch("").replace(TOKEN, "a b"),
            launch("").replace(TOKEN, &"a".repeat(129)),
            launch("").replace(KEY, "k/+="),
            launch("").replace("sha256:", "md5:aaaaaaa"),
            launch("").replace(&"a".repeat(64), &"A".repeat(64)),
            launch("").replace(r#""v":1"#, r#""v":2"#),
            "not json".to_string(),
            r#"{"v":1,"t":"surprise"}"#.to_string(),
        ] {
            let r = parse_line(&bad);
            assert!(r.is_err(), "{bad}");
            assert!(!r.unwrap_err().contains(TOKEN));
        }
    }

    #[test]
    fn a_refusal_carries_its_next_steps() {
        let l = r#"{"v":1,"t":"refused","code":"up","reason":"unprovisioned","message":"no Gnomon home","next":["gnomon identity init"]}"#;
        let ChannelLine::Refused { reason, next, .. } = parse_line(l).unwrap() else { panic!() };
        assert_eq!(reason, "unprovisioned");
        assert_eq!(next, vec!["gnomon identity init".to_string()]);
    }

    #[test]
    fn a_setup_line_parses_and_never_debug_prints_the_token() {
        let tok = "A".repeat(43);
        let l = format!(r#"{{"v":1,"t":"setup","port":4321,"setupToken":"{tok}","setupPublicKey":"{KEY}","bundleHash":"sha256:{}","expiresAt":1}}"#, "a".repeat(64));
        let ChannelLine::Setup(g) = parse_line(&l).unwrap() else { panic!("not a setup line") };
        assert_eq!(g.url(), format!("http://127.0.0.1:4321/#setup={tok}&k={KEY}"));
        assert!(!format!("{:?}", g).contains(&tok));
        for bad in [l.replace(&tok, "short"), l.replace(&tok, &"A".repeat(44)), l.replace("4321", "0"), l.replace("sha256:", "md5:")] {
            assert!(parse_line(&bad).is_err(), "{bad}");
        }
    }

    const SHOW_ID: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const HSID: &str = "hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAV";

    fn show(window: &str, extra: &str) -> String {
        format!(r#"{{"v":1,"t":"show","window":"{window}","showId":"{SHOW_ID}","hsid":"{HSID}","keyboard":false{extra}}}"#)
    }

    fn launch_extra() -> String {
        format!(r#","port":4321,"launchToken":"{TOKEN}","kernelPublicKey":"{KEY}","bundleHash":"sha256:{}""#, "a".repeat(64))
    }

    #[test]
    fn a_show_for_the_small_window_with_a_grant_parses_and_builds_the_session_url() {
        let ChannelLine::Show(sh) = parse_line(&show("small", &launch_extra())).unwrap() else { panic!("not a show") };
        assert_eq!(sh.window, AppWindow::Small);
        assert_eq!(sh.show_id, SHOW_ID);
        assert_eq!(sh.hsid, HSID);
        assert!(!sh.keyboard);
        let g = sh.launch.expect("a grant for a window that is not open");
        assert_eq!(g.url_session(HSID), format!("http://127.0.0.1:4321/#launch={TOKEN}&k={KEY}&window=session&hsid={HSID}"));
        let dbg = format!("{g:?}");
        assert!(!dbg.contains(TOKEN) && !dbg.contains(KEY), "{dbg}");
    }

    #[test]
    fn a_show_without_a_grant_parses_for_an_open_small_window_and_for_the_main_window() {
        let ChannelLine::Show(sh) = parse_line(&show("small", "")).unwrap() else { panic!() };
        assert!(sh.launch.is_none());
        let ChannelLine::Show(m) = parse_line(&show("main", "")).unwrap() else { panic!() };
        assert_eq!(m.window, AppWindow::Main);
        assert!(m.launch.is_none());
    }

    #[test]
    fn falsifier_a_show_outside_its_closed_forms_is_refused() {
        for bad in [
            show("page", ""),
            show("small", "").replace(SHOW_ID, "01arz3ndektsv4rrffq69g5fav"),
            show("small", "").replace(SHOW_ID, "81ARZ3NDEKTSV4RRFFQ69G5FAV"),
            show("small", "").replace(SHOW_ID, "01ARZ3NDEKTSV4RRFFQ69G5FA"),
            show("small", "").replace(HSID, "hsid:v1:short"),
            show("small", "").replace(HSID, "hsid:v2:01ARZ3NDEKTSV4RRFFQ69G5FAV"),
            show("small", "").replace(HSID, "hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAV&window=main"),
            show("small", "").replace(r#""keyboard":false"#, r#""keyboard":"no""#),
            show("small", "").replace(r#","keyboard":false"#, ""),
            show("small", &launch_extra().replace(TOKEN, "a b")),
            show("small", &format!("{},\"look\":\"x\"", launch_extra())),
            show("small", r#","launchToken":"tok""#),
            show("main", &launch_extra()),
        ] {
            assert!(parse_line(&bad).is_err(), "must refuse {bad}");
        }
    }

    #[test]
    fn a_raised_line_names_its_window_show_and_answer() {
        let small: serde_json::Value = serde_json::from_str(&raised_line(AppWindow::Small, Some(SHOW_ID), true)).unwrap();
        assert_eq!(small, serde_json::json!({"v":1,"t":"raised","window":"small","showId":SHOW_ID,"ok":true}));
        let no: serde_json::Value = serde_json::from_str(&raised_line(AppWindow::Small, Some(SHOW_ID), false)).unwrap();
        assert_eq!(no["ok"], serde_json::Value::Bool(false));
        let main: serde_json::Value = serde_json::from_str(&raised_line(AppWindow::Main, None, true)).unwrap();
        assert_eq!(main, serde_json::json!({"v":1,"t":"raised","window":"main","ok":true}));
        let main_show: serde_json::Value = serde_json::from_str(&raised_line(AppWindow::Main, Some(SHOW_ID), true)).unwrap();
        assert_eq!(main_show["showId"], serde_json::Value::String(SHOW_ID.into()));
        // the line is one line: no newline inside it, and the kernel's own reader accepts it as a JSON object
        assert!(!small.to_string().contains('\n'));
    }

    #[test]
    fn a_raise_names_its_window_keyboard_and_show() {
        let small = format!(r#"{{"v":1,"t":"raise","window":"small","keyboard":false,"showId":"{SHOW_ID}"}}"#);
        let ChannelLine::Raise(r) = parse_line(&small).unwrap() else { panic!() };
        assert_eq!(r, RaiseLine { window: AppWindow::Small, keyboard: false, show_id: Some(SHOW_ID.into()) });
        // open-main: the main window, no show, keyboard true (a press in Gnomon)
        let ChannelLine::Raise(m) = parse_line(r#"{"v":1,"t":"raise","window":"main","keyboard":true}"#).unwrap() else { panic!() };
        assert_eq!(m, RaiseLine { window: AppWindow::Main, keyboard: true, show_id: None });
    }

    #[test]
    fn falsifier_a_raise_outside_its_closed_forms_is_refused() {
        for bad in [
            r#"{"v":1,"t":"raise","window":"small","keyboard":false}"#,
            r#"{"v":1,"t":"raise","window":"main"}"#,
            r#"{"v":1,"t":"raise","window":"other","keyboard":false}"#,
            r#"{"v":1,"t":"raise","window":"main","keyboard":"yes"}"#,
            r#"{"v":1,"t":"raise","window":"main","keyboard":false,"showId":"bad"}"#,
        ] {
            assert!(parse_line(bad).is_err(), "must refuse {bad}");
        }
    }
}
