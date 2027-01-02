//! Native macOS Liquid Glass (`NSGlassEffectView`) behind-window backdrop bridge.

use std::ffi::c_void;

unsafe extern "C" {
    fn openpaper_apply_macos_glass(ns_window: *mut c_void);
    fn openpaper_set_macos_appearance(ns_window: *mut c_void, is_dark: i32);
    fn openpaper_screen_ppi(ns_window: *mut c_void) -> f64;
    fn openpaper_center_lights(ns_window: *mut c_void, bar: f64);
    fn openpaper_full_frames(ns_window: *mut c_void);
}

pub fn apply_window_glass(window: &tauri::WebviewWindow) {
    if let Ok(ns_win) = window.ns_window() {
        unsafe {
            openpaper_apply_macos_glass(ns_win);
            // Every window of ours comes by here, and each has a page that is dragged or scrolled.
            openpaper_full_frames(ns_win);
        }
    }
}

/// How high the bar with the tabs is: `--topbar-h` in type.css.
const BAR: f64 = 42.0;

/// Keeps the window's own three buttons in the middle of the bar with the tabs.
pub fn center_lights(window: &tauri::WebviewWindow) {
    if let Ok(ns_win) = window.ns_window() {
        unsafe {
            openpaper_center_lights(ns_win, BAR);
        }
    }
}

pub fn set_window_appearance(window: &tauri::WebviewWindow, is_dark: bool) {
    if let Ok(ns_win) = window.ns_window() {
        unsafe {
            openpaper_set_macos_appearance(ns_win, if is_dark { 1 } else { 0 });
        }
    }
}

/// Points per inch of the window's screen. Call it on the main thread.
pub fn screen_ppi(window: &tauri::WebviewWindow) -> Option<f64> {
    let ns_win = window.ns_window().ok()?;
    let ppi = unsafe { openpaper_screen_ppi(ns_win) };
    // Televisions and projectors say all sorts of things.
    (40.0..=400.0).contains(&ppi).then_some(ppi)
}
