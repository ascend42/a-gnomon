//! #gnomon-wrapper small session window (design 4b, `app-key-design-2026-12-25.md` 2.8 and 5). The kernel asks for a
//! session to be shown with a `show` line; the window is built hidden (again, after its page was replaced), and only ever RAISED by a
//! `raise` line the kernel sends after the page answered `shown`. Nothing here reads a page or answers one: the page
//! decides whether it is in use (`in-use`), and the kernel decides which window and which session.
//!
//! The decisions are pure and tested here: which show opens or reuses the window, and what the raise script tells the
//! page. The Tauri calls (build, show, destroy) are in main.rs, and the macOS front-without-key call is
//! [`order_front_without_key`].
use crate::contract::{AppWindow, RaiseLine};
use std::time::Duration;

/// The Tauri label of the small session window (one per wrapper run).
pub const SESSION_LABEL: &str = "session";
/// The Tauri label of Gnomon's own window (main.rs builds it as "main").
pub const MAIN_LABEL: &str = "main";
/// The small window's size (screen F: 480 by 600).
pub const SESSION_SIZE: (f64, f64) = (480.0, 600.0);
/// Aegis L6 (review S2): how long a replacement waits for its old window's label to be freed. Tauri's destroy only queues
/// the close on the main loop, and a build under the same label before it runs fails; two seconds is many loop turns.
pub const REPLACE_FREE_WAIT: Duration = Duration::from_secs(2);
/// The poll step of that wait: short enough that a free label is built at once, long enough not to spin.
pub const REPLACE_FREE_STEP: Duration = Duration::from_millis(20);

/// Polls `still_there` until it is false or `bound` has passed. True when the label is free within the bound. Called off
/// the UI thread (the channel reader), never by the main loop.
pub fn wait_until_free(mut still_there: impl FnMut() -> bool, bound: Duration, step: Duration) -> bool {
    let end = std::time::Instant::now() + bound;
    loop {
        if !still_there() {
            return true;
        }
        if std::time::Instant::now() >= end {
            return false;
        }
        std::thread::sleep(step);
    }
}

/// What a `show` line asks the wrapper to do.
#[derive(Debug, PartialEq, Eq)]
pub enum ShowAction {
    /// build the small window (hidden), with the grant the line carries
    Create,
    /// the small window is open but its page is gone: destroy it, then build it (hidden) with the grant the line carries
    Replace,
    /// nothing to build: the page already has the window, and gets the show on its own socket. Never a navigation.
    Reuse,
    /// the line cannot be carried out; the kernel's two-second wait answers `no-window`
    Refuse(&'static str),
}

/// The show decision. `open` is whether the small window exists in this run; `has_launch` is whether the line carries
/// a launch grant. The kernel sends a launch only when the small window has no live page (not open, or its page died),
/// so a launch for an open window means its page is gone and it is replaced. The main window never takes one, and an
/// open small window without a launch is never navigated, so a window in use is never swapped under the person.
pub fn show_action(window: AppWindow, open: bool, has_launch: bool) -> ShowAction {
    match (window, open, has_launch) {
        (AppWindow::Main, _, true) => ShowAction::Refuse("the main window takes no launch"),
        (AppWindow::Main, _, false) => ShowAction::Reuse,
        (AppWindow::Small, true, true) => ShowAction::Replace,
        (AppWindow::Small, true, false) => ShowAction::Reuse,
        (AppWindow::Small, false, true) => ShowAction::Create,
        (AppWindow::Small, false, false) => ShowAction::Refuse("no small window is open and the show carries no launch"),
    }
}

/// The script the wrapper runs in the window it raised. It sends the page one fixed hook name with three values the
/// wrapper itself produced (a window name, a bool, a checked ULID), so no page text is ever in it. The page starts its
/// own press guard (the showWait rule of screen F, and R3 after open-main); the page does nothing else with it.
pub fn raise_script(r: &RaiseLine) -> String {
    let window = match r.window {
        AppWindow::Small => "small",
        AppWindow::Main => "main",
    };
    let show_id = match &r.show_id {
        Some(id) => format!("\"{id}\""),
        None => "null".to_string(),
    };
    format!("window.gnomonRaised&&window.gnomonRaised({{window:\"{window}\",keyboard:{},showId:{show_id}}});", r.keyboard)
}

/// The label of the window a raise or show names.
pub fn label_of(window: AppWindow) -> &'static str {
    match window {
        AppWindow::Small => SESSION_LABEL,
        AppWindow::Main => MAIN_LABEL,
    }
}

/// Bring a hidden or behind window to the front WITHOUT making it key (the keyboard stays where it was). Tauri's
/// `show()` makes the window key, so this uses `orderFrontRegardless` on its NSWindow (P2 in the app-key probes: it
/// stayed on top of every normal window and the app in use kept the keyboard). Must run on the main thread.
#[cfg(target_os = "macos")]
pub fn order_front_without_key(w: &tauri::WebviewWindow) -> Result<(), String> {
    let ptr = w.ns_window().map_err(|e| e.to_string())? as *mut objc2::runtime::AnyObject;
    if ptr.is_null() {
        return Err("the window has no NSWindow".into());
    }
    // SAFETY: `ptr` is the NSWindow Tauri returned for this live window, used on the main thread. orderFrontRegardless
    // takes no argument and returns nothing; it does not make the window key.
    unsafe {
        let window: &objc2::runtime::AnyObject = &*ptr;
        let _: () = objc2::msg_send![window, orderFrontRegardless];
    }
    Ok(())
}

/// One step of bringing a window forward (the pure plan of [`front_plan`]; run by main.rs `front_window`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrontStep {
    /// NSApplication unhideWithoutActivation: a Cmd-H hidden app's windows come back, the app in use keeps the keyboard
    UnhideAppWithoutActivation,
    /// NSApplication unhide: the normal unhide (keyboard true only: the window will take the keyboard anyway)
    UnhideApp,
    /// NSWindow deminiaturize: a window in the Dock comes back, without becoming key
    Deminiaturize,
    /// Tauri unminimize (keyboard true)
    Unminimise,
    /// NSWindow orderFrontRegardless: forward without becoming key (keyboard false)
    OrderFrontRegardless,
    /// Tauri show (keyboard true)
    Show,
    /// Tauri set_focus (keyboard true)
    Focus,
}

/// The steps that bring a window forward. Without `keyboard` the window comes forward and the app in use keeps the
/// keyboard: an activating call (unhide, show, focus) is never among them. With `keyboard` the window is unminimised,
/// shown and focused as a normal window is. A hidden app is unhidden first, and the minimised window restored first.
pub fn front_plan(keyboard: bool, minimised: bool, app_hidden: bool) -> Vec<FrontStep> {
    let mut steps = Vec::new();
    if keyboard {
        if app_hidden {
            steps.push(FrontStep::UnhideApp);
        }
        if minimised {
            steps.push(FrontStep::Unminimise);
        }
        steps.push(FrontStep::Show);
        steps.push(FrontStep::Focus);
    } else {
        if app_hidden {
            steps.push(FrontStep::UnhideAppWithoutActivation);
        }
        if minimised {
            steps.push(FrontStep::Deminiaturize);
        }
        steps.push(FrontStep::OrderFrontRegardless);
    }
    steps
}

/// Whether the app (Gnomon) is hidden by Cmd-H. macOS only; false elsewhere.
#[cfg(target_os = "macos")]
pub fn app_is_hidden() -> bool {
    // SAFETY: NSApplication.sharedApplication exists once AppKit runs; isHidden takes no argument and returns a BOOL.
    unsafe {
        let app: *mut objc2::runtime::AnyObject = objc2::msg_send![objc2::class!(NSApplication), sharedApplication];
        if app.is_null() {
            return false;
        }
        let hidden: bool = objc2::msg_send![&*app, isHidden];
        hidden
    }
}

#[cfg(not(target_os = "macos"))]
pub fn app_is_hidden() -> bool {
    false
}

/// Unhide the app's windows: without activation (keyboard false) or the normal unhide (keyboard true). macOS only.
#[cfg(target_os = "macos")]
pub fn unhide_app(activate: bool) -> Result<(), String> {
    // SAFETY: sharedApplication is non-null on the main thread; both selectors take no argument (unhide: takes a sender,
    // passed as nil) and return nothing.
    unsafe {
        let app: *mut objc2::runtime::AnyObject = objc2::msg_send![objc2::class!(NSApplication), sharedApplication];
        if app.is_null() {
            return Err("no NSApplication".into());
        }
        let app: &objc2::runtime::AnyObject = &*app;
        if activate {
            let nil: *mut objc2::runtime::AnyObject = std::ptr::null_mut();
            let _: () = objc2::msg_send![app, unhide: nil];
        } else {
            let _: () = objc2::msg_send![app, unhideWithoutActivation];
        }
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn unhide_app(_activate: bool) -> Result<(), String> {
    Ok(())
}

/// Restore a minimised window to the screen without making it key (NSWindow deminiaturize:). macOS only.
#[cfg(target_os = "macos")]
pub fn deminiaturize(w: &tauri::WebviewWindow) -> Result<(), String> {
    let ptr = w.ns_window().map_err(|e| e.to_string())? as *mut objc2::runtime::AnyObject;
    if ptr.is_null() {
        return Err("the window has no NSWindow".into());
    }
    // SAFETY: `ptr` is the live NSWindow Tauri returned, used on the main thread; deminiaturize: takes a sender (nil).
    unsafe {
        let window: &objc2::runtime::AnyObject = &*ptr;
        let nil: *mut objc2::runtime::AnyObject = std::ptr::null_mut();
        let _: () = objc2::msg_send![window, deminiaturize: nil];
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn deminiaturize(_w: &tauri::WebviewWindow) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_destroyed_label_is_waited_for_within_the_bound_and_no_longer() {
        // the label is freed a few polls later: the wait returns true, and the build may run
        let mut polls = 0;
        assert!(wait_until_free(|| { polls += 1; polls < 4 }, Duration::from_secs(2), Duration::from_millis(1)));
        assert_eq!(polls, 4);
        // a label that never frees: the wait gives up at the bound, false
        assert!(!wait_until_free(|| true, Duration::from_millis(20), Duration::from_millis(1)));
        // a free label is free at once, with no sleep
        assert!(wait_until_free(|| false, Duration::ZERO, Duration::from_secs(60)));
    }

    #[test]
    fn a_show_opens_the_small_window_only_with_a_grant_and_never_navigates_an_open_one() {
        assert_eq!(show_action(AppWindow::Small, false, true), ShowAction::Create);
        assert!(matches!(show_action(AppWindow::Small, false, false), ShowAction::Refuse(_)));
        assert_eq!(show_action(AppWindow::Small, true, false), ShowAction::Reuse);
    }

    #[test]
    fn an_open_small_window_is_replaced_only_by_a_show_that_carries_a_fresh_launch() {
        // the kernel sends a launch only when no live page is connected: that window's page is gone, so it is replaced
        assert_eq!(show_action(AppWindow::Small, true, true), ShowAction::Replace);
        // with no launch an open window is reused, never navigated (a window in use keeps its page)
        assert_eq!(show_action(AppWindow::Small, true, false), ShowAction::Reuse);
    }

    #[test]
    fn the_main_window_is_only_reused_and_never_takes_a_grant() {
        assert_eq!(show_action(AppWindow::Main, true, false), ShowAction::Reuse);
        assert_eq!(show_action(AppWindow::Main, false, false), ShowAction::Reuse);
        assert!(matches!(show_action(AppWindow::Main, true, true), ShowAction::Refuse(_)));
    }

    #[test]
    fn the_raise_script_is_one_fixed_hook_with_wrapper_made_values() {
        let id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
        let s = raise_script(&RaiseLine { window: AppWindow::Small, keyboard: false, show_id: Some(id.into()) });
        assert_eq!(s, format!("window.gnomonRaised&&window.gnomonRaised({{window:\"small\",keyboard:false,showId:\"{id}\"}});"));
        let m = raise_script(&RaiseLine { window: AppWindow::Main, keyboard: true, show_id: None });
        assert_eq!(m, "window.gnomonRaised&&window.gnomonRaised({window:\"main\",keyboard:true,showId:null});");
        // nothing but the hook and the three values is in the script
        assert!(!s.contains("location") && !s.contains("eval") && !s.contains("document"));
    }

    #[test]
    fn the_window_labels_are_the_two_we_build() {
        assert_eq!(label_of(AppWindow::Small), "session");
        assert_eq!(label_of(AppWindow::Main), "main");
        assert_eq!(SESSION_SIZE, (480.0, 600.0));
    }

    #[test]
    fn without_keyboard_no_step_activates_and_a_minimised_or_hidden_window_comes_back() {
        assert_eq!(front_plan(false, false, false), vec![FrontStep::OrderFrontRegardless]);
        assert_eq!(front_plan(false, true, false), vec![FrontStep::Deminiaturize, FrontStep::OrderFrontRegardless]);
        assert_eq!(front_plan(false, false, true), vec![FrontStep::UnhideAppWithoutActivation, FrontStep::OrderFrontRegardless]);
        assert_eq!(front_plan(false, true, true), vec![FrontStep::UnhideAppWithoutActivation, FrontStep::Deminiaturize, FrontStep::OrderFrontRegardless]);
        for minimised in [false, true] {
            for hidden in [false, true] {
                let steps = front_plan(false, minimised, hidden);
                assert!(!steps.iter().any(|s| matches!(s, FrontStep::UnhideApp | FrontStep::Show | FrontStep::Focus | FrontStep::Unminimise)), "{steps:?}");
            }
        }
    }

    #[test]
    fn with_keyboard_the_window_is_unminimised_shown_and_focused_after_any_unhide() {
        assert_eq!(front_plan(true, false, false), vec![FrontStep::Show, FrontStep::Focus]);
        assert_eq!(front_plan(true, true, false), vec![FrontStep::Unminimise, FrontStep::Show, FrontStep::Focus]);
        assert_eq!(front_plan(true, true, true), vec![FrontStep::UnhideApp, FrontStep::Unminimise, FrontStep::Show, FrontStep::Focus]);
    }
}
