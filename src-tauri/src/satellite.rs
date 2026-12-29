//! Windows that belong to a paper: a piece of it held in sight, or one of its notes. Each was opened from a
//! window that has the paper in a tab, and closes when that tab, or that window, does.

use crate::library::Library;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::{Emitter, Manager, TitleBarStyle, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Piece,
    Note,
}

#[derive(Clone, Debug)]
struct Satellite {
    label: String,
    kind: Kind,
    /// The window that has the paper.
    owner: String,
    doc_id: String,
}

static ALL: Mutex<Vec<Satellite>> = Mutex::new(Vec::new());
fn all() -> std::sync::MutexGuard<'static, Vec<Satellite>> {
    ALL.lock().unwrap_or_else(|e| e.into_inner())
}

/// Where a window goes on its screen, in the screen's points.
#[derive(Clone, Copy, PartialEq, Debug, serde::Deserialize)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

const EDGE: f64 = 12.0;
/// The menu bar, and what is left of the Dock.
const TOP: f64 = 36.0;

/// `want` made to fit on `screen`.
fn fit(want: Place, screen: Place) -> Place {
    let width = want.width.min(screen.width - 2.0 * EDGE);
    let height = want.height.min((screen.height - TOP - EDGE) * 0.85);
    let between = |v: f64, low: f64, high: f64| v.min(high).max(low);
    Place {
        x: between(want.x, screen.x + EDGE, screen.x + screen.width - width - EDGE),
        y: between(want.y, screen.y + TOP, screen.y + screen.height - height - EDGE),
        width,
        height,
    }
}

/// `at`, given within `owner`, as a place on the screen `owner` is on.
fn on_screen(owner: &WebviewWindow, at: Place) -> Option<Place> {
    let scale = owner.scale_factor().ok()?;
    let from = owner.inner_position().ok()?.to_logical::<f64>(scale);
    let monitor = owner.current_monitor().ok()??;
    let (pos, size) = (monitor.position().to_logical::<f64>(scale), monitor.size().to_logical::<f64>(scale));
    let screen = Place { x: pos.x, y: pos.y, width: size.width, height: size.height };
    Some(fit(Place { x: from.x + at.x, y: from.y + at.y, ..at }, screen))
}

/// Opens a window for `doc_id`; `init` is what its page finds when it loads.
pub fn open(owner: &WebviewWindow, kind: Kind, doc_id: &str, title: &str, init: &str, at: Option<Place>) -> Result<(), String> {
    static SEQ: AtomicUsize = AtomicUsize::new(1);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let label = match kind {
        Kind::Piece => format!("paper-piece-{n}"),
        Kind::Note => format!("paper-note-{n}"),
    };
    let app = owner.app_handle();
    let mut window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title(if title.trim().is_empty() { "Readdikulus" } else { title.trim() })
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .transparent(true)
        .initialization_script(init);
    window = match kind {
        // It would be behind the paper after the first click there.
        Kind::Piece => window.inner_size(480.0, 360.0).min_inner_size(220.0, 120.0).always_on_top(true),
        Kind::Note => window.inner_size(520.0, 640.0).min_inner_size(320.0, 260.0),
    };
    if let Some(p) = at.and_then(|at| on_screen(owner, at)) {
        window = window.inner_size(p.width, p.height).position(p.x, p.y);
    }
    all().push(Satellite { label: label.clone(), kind, owner: owner.label().into(), doc_id: doc_id.into() });
    match window.build() {
        Ok(win) => {
            crate::glass::apply_window_glass(&win);
            Ok(())
        }
        Err(e) => {
            all().retain(|s| s.label != label);
            Err(format!("Couldn't open a new window: {e}"))
        }
    }
}

fn close(app: &tauri::AppHandle, gone: Vec<Satellite>) {
    for s in gone {
        match s.kind {
            Kind::Piece => {
                if let Some(w) = app.get_webview_window(&s.label) {
                    let _ = w.destroy();
                }
            }
            // It saves what was written, then closes itself.
            Kind::Note => {
                let _ = app.emit_to(&s.label, "close-note", ());
            }
        }
    }
}

/// Those of `owner` whose paper is in none of its tabs.
fn left_over(all: &[Satellite], owner: &str, open: &[String]) -> Vec<Satellite> {
    all.iter().filter(|s| s.owner == owner && !open.contains(&s.doc_id)).cloned().collect()
}

/// `open`: the papers `owner` has in its tabs now.
pub fn keep(app: &tauri::AppHandle, library: &Library, owner: &str, open: &[String]) {
    // The tabs may not have heard yet that a paper goes on under another ID.
    let open: Vec<String> = open.iter().map(|id| library.current_id(id)).collect();
    let gone = left_over(&all(), owner, &open);
    close(app, gone);
}

/// A window was closed: it is forgotten, and its own go with it.
pub fn window_gone(app: &tauri::AppHandle, label: &str) {
    let gone = {
        let mut all = all();
        all.retain(|s| s.label != label);
        left_over(&all, label, &[])
    };
    if !gone.is_empty() {
        // Not from within the event loop, which is still busy with the window that went.
        let app = app.clone();
        std::thread::spawn(move || close(&app, gone));
    }
}

/// Papers that go on under another ID keep their windows.
pub fn follow(from: &[String], to: &str) {
    all().iter_mut().filter(|s| from.contains(&s.doc_id)).for_each(|s| s.doc_id = to.into());
}

/// The paper moves from one window to another, and its windows with it.
pub fn hand_over(doc_id: &str, from: &str, to: &str) {
    all().iter_mut().filter(|s| s.owner == from && s.doc_id == doc_id).for_each(|s| s.owner = to.into());
}

/// Shows where a piece is in its paper, in the window that has the paper.
pub fn go_to(piece: &WebviewWindow, from: &str) -> Result<(), String> {
    let s = all().iter().find(|s| s.label == piece.label()).cloned().ok_or("The paper is closed")?;
    let app = piece.app_handle();
    let owner = app.get_webview_window(&s.owner).ok_or("The paper is closed")?;
    let _ = owner.unminimize();
    let _ = owner.set_focus();
    app.emit_to(&s.owner, "go-to-piece", serde_json::json!({ "docId": s.doc_id, "from": from })).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_open_on_the_screen() {
        let screen = Place { x: 1440.0, y: -200.0, width: 1000.0, height: 800.0 };
        let there = Place { x: 1600.0, y: 0.0, width: 300.0, height: 200.0 };
        assert_eq!(fit(there, screen), there);
        let far = fit(Place { x: 9000.0, y: 9000.0, width: 300.0, height: 200.0 }, screen);
        assert_eq!((far.x, far.y), (2440.0 - 300.0 - EDGE, 600.0 - 200.0 - EDGE));
        let big = fit(Place { x: 0.0, y: -900.0, width: 5000.0, height: 5000.0 }, screen);
        assert_eq!((big.x, big.y, big.width), (1440.0 + EDGE, -200.0 + TOP, 1000.0 - 2.0 * EDGE));
        assert!(big.height < 700.0);
    }

    #[test]
    fn a_window_goes_with_the_tab_it_came_from() {
        let s = |label: &str, owner: &str, doc: &str| Satellite { label: label.into(), kind: Kind::Piece, owner: owner.into(), doc_id: doc.into() };
        let all = [s("a", "main", "one"), s("b", "main", "two"), s("c", "paper-1", "one")];
        let labels = |v: Vec<Satellite>| v.into_iter().map(|s| s.label).collect::<Vec<_>>();
        assert_eq!(labels(left_over(&all, "main", &["one".into()])), ["b"]);
        assert_eq!(labels(left_over(&all, "main", &["one".into(), "two".into()])), [""; 0]);
        assert_eq!(labels(left_over(&all, "paper-1", &[])), ["c"]);
    }
}
