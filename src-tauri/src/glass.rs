//! Native macOS Liquid Glass (`NSGlassEffectView`) behind-window backdrop bridge.

use std::ffi::c_void;

unsafe extern "C" {
    fn openpaper_apply_macos_glass(ns_window: *mut c_void);
    fn openpaper_set_macos_appearance(ns_window: *mut c_void, is_dark: i32);
}

pub fn apply_window_glass(window: &tauri::WebviewWindow) {
    if let Ok(ns_win) = window.ns_window() {
        unsafe {
            openpaper_apply_macos_glass(ns_win);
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
