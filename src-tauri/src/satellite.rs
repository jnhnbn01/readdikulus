//! Windows that belong to a paper: a piece of it held in sight, or one of its notes. Each was opened from a
//! window that has the paper in a tab, and closes when that tab, or that window, does. Pieces are there only while
//! their paper is the one shown: they are remembered with it, and stand where they were when it is shown again.

use crate::library::Library;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;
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
    /// For a piece: what is kept of it, with where it stands now.
    kept: Option<Kept>,
}

/// A piece as it is remembered with its paper: which figure or part of a page it is, not what it looks like.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    piece: Value,
    /// On the screens, in points.
    place: Place,
    on_top: bool,
}

#[derive(Default)]
struct Windows {
    all: Vec<Satellite>,
    /// Pieces of papers that are not shown.
    asleep: Vec<(String, Kept)>,
    /// Papers whose remembered pieces were read from disk.
    read: HashSet<String>,
}

static WINDOWS: Mutex<Option<Windows>> = Mutex::new(None);
fn with<T>(f: impl FnOnce(&mut Windows) -> T) -> T {
    f(WINDOWS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default())
}
/// Tabs can be switched faster than windows open and close.
static TURN: Mutex<()> = Mutex::new(());
static LEAVING: AtomicBool = AtomicBool::new(false);

impl Windows {
    /// Everything remembered with a paper: its pieces on screen, then those put away.
    fn of(&self, doc_id: &str) -> Vec<Kept> {
        let shown = self.all.iter().filter(|s| s.doc_id == doc_id).filter_map(|s| s.kept.clone());
        shown.chain(self.asleep.iter().filter(|(id, _)| id == doc_id).map(|(_, k)| k.clone())).collect()
    }

    /// Puts away the pieces of `owner` whose paper it doesn't show. Returns their windows and papers.
    fn put_away(&mut self, owner: &str, shown: &[String]) -> Vec<(String, String)> {
        let mut gone = Vec::new();
        let asleep = &mut self.asleep;
        self.all.retain(|s| {
            let Some(kept) = s.kept.as_ref().filter(|_| s.owner == owner && !shown.contains(&s.doc_id)) else { return true };
            asleep.push((s.doc_id.clone(), kept.clone()));
            gone.push((s.label.clone(), s.doc_id.clone()));
            false
        });
        gone
    }

    /// The notes of `owner` whose paper is in none of its tabs.
    fn notes_left(&self, owner: &str, open: &[String]) -> Vec<String> {
        self.all.iter().filter(|s| s.kind == Kind::Note && s.owner == owner && !open.contains(&s.doc_id)).map(|s| s.label.clone()).collect()
    }

    fn wake(&mut self, doc_id: &str) -> Vec<Kept> {
        let (up, rest) = std::mem::take(&mut self.asleep).into_iter().partition(|(id, _)| id == doc_id);
        self.asleep = rest;
        let up: Vec<(String, Kept)> = up;
        up.into_iter().map(|(_, k)| k).collect()
    }
}

/// Where a window goes, in points.
#[derive(Clone, Copy, PartialEq, Debug, serde::Serialize, serde::Deserialize)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

const EDGE: f64 = 12.0;
/// The menu bar, and what is left of the Dock.
const TOP: f64 = 36.0;

/// `want` made to fit on `screen`, at most `share` of its height.
fn fit(want: Place, screen: Place, share: f64) -> Place {
    let width = want.width.min(screen.width - 2.0 * EDGE);
    let height = want.height.min((screen.height - TOP - EDGE) * share);
    let between = |v: f64, low: f64, high: f64| v.min(high).max(low);
    Place {
        x: between(want.x, screen.x + EDGE, screen.x + screen.width - width - EDGE),
        y: between(want.y, screen.y + TOP, screen.y + screen.height - height - EDGE),
        width,
        height,
    }
}

/// A place that was used before, on the screen it was on; when that one is gone, on `here`.
fn back_on(want: Place, screens: &[Place], here: Place) -> Place {
    let (x, y) = (want.x + want.width / 2.0, want.y + 16.0);
    let there = screens.iter().find(|s| x >= s.x && x < s.x + s.width && y >= s.y && y < s.y + s.height);
    match there {
        // As it was left, even partly off the screen: its bar can be reached.
        Some(_) => want,
        None => fit(want, here, 1.0),
    }
}

fn screen_of(m: &tauri::Monitor) -> Place {
    let scale = m.scale_factor();
    let (pos, size) = (m.position().to_logical::<f64>(scale), m.size().to_logical::<f64>(scale));
    Place { x: pos.x, y: pos.y, width: size.width, height: size.height }
}

/// Where a window stands now.
fn place_of(w: &WebviewWindow) -> Option<Place> {
    let scale = w.scale_factor().ok()?;
    let (pos, size) = (w.outer_position().ok()?.to_logical::<f64>(scale), w.inner_size().ok()?.to_logical::<f64>(scale));
    (size.width > 1.0 && size.height > 1.0).then_some(Place { x: pos.x, y: pos.y, width: size.width, height: size.height })
}

fn build(app: &tauri::AppHandle, label: &str, title: &str, init: &str, more: impl FnOnce(Builder) -> Builder) -> Result<WebviewWindow, String> {
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(if title.trim().is_empty() { "Readdikulus" } else { title.trim() })
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .transparent(true)
        .initialization_script(init);
    let win = more(window).build().map_err(|e| format!("Couldn't open a new window: {e}"))?;
    crate::glass::apply_window_glass(&win);
    Ok(win)
}
type Builder<'a> = WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle>;

fn next(kind: &str) -> String {
    static SEQ: AtomicUsize = AtomicUsize::new(1);
    format!("paper-{kind}-{}", SEQ.fetch_add(1, Ordering::Relaxed))
}

/// Opens a note of `doc_id`; `init` is what its page finds when it loads.
pub fn open_note(owner: &WebviewWindow, doc_id: &str, title: &str, init: &str) -> Result<(), String> {
    let label = next("note");
    with(|w| w.all.push(Satellite { label: label.clone(), kind: Kind::Note, owner: owner.label().into(), doc_id: doc_id.into(), kept: None }));
    let made = build(owner.app_handle(), &label, title, init, |w| w.inner_size(520.0, 640.0).min_inner_size(320.0, 260.0));
    if made.is_err() {
        with(|w| w.all.retain(|s| s.label != label));
    }
    made.map(|_| ())
}

/// Opens a piece. `again`: it stood there before, so it keeps its size.
fn show_piece(app: &tauri::AppHandle, owner: &str, doc_id: &str, mut kept: Kept, again: bool) -> Result<(), String> {
    let label = next("piece");
    // The paper may go on under another ID by now.
    kept.piece["docId"] = doc_id.into();
    let title = kept.piece["label"].as_str().unwrap_or_default().to_string();
    let init = format!("window.__READDIKULUS_PIECE__ = {};", serde_json::json!({ "piece": kept.piece, "onTop": kept.on_top, "again": again }));
    let Place { x, y, width, height } = kept.place;
    let on_top = kept.on_top;
    with(|w| w.all.push(Satellite { label: label.clone(), kind: Kind::Piece, owner: owner.into(), doc_id: doc_id.into(), kept: Some(kept) }));
    // A new one shows itself once it has something to show, and its size. One that comes back leaves the keys to
    // the window its paper is in.
    let made = build(app, &label, &title, &init, |w| {
        w.min_inner_size(220.0, 120.0).inner_size(width, height).position(x, y).always_on_top(on_top).visible(again).focused(!again)
    });
    match made {
        Ok(win) => {
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(3000));
                if !win.is_visible().unwrap_or(true) {
                    let _ = win.show();
                }
            });
            Ok(())
        }
        Err(e) => {
            with(|w| w.all.retain(|s| s.label != label));
            Err(e)
        }
    }
}

/// Opens a new piece of `doc_id`. `at`: where, within `owner`.
pub fn open_piece(owner: &WebviewWindow, library: &Library, doc_id: &str, piece: Value, at: Place) -> Result<(), String> {
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    let doc_id = &library.current_id(doc_id);
    wake(owner.app_handle(), library, owner.label(), doc_id);
    let place = (|| {
        let from = owner.inner_position().ok()?.to_logical::<f64>(owner.scale_factor().ok()?);
        let screen = screen_of(&owner.current_monitor().ok()??);
        Some(fit(Place { x: from.x + at.x, y: from.y + at.y, ..at }, screen, 0.85))
    })();
    show_piece(owner.app_handle(), owner.label(), doc_id, Kept { piece, place: place.unwrap_or(at), on_top: true }, false)?;
    remember(library, doc_id);
    Ok(())
}

/// Writes down which pieces a paper has.
fn remember(library: &Library, doc_id: &str) {
    if LEAVING.load(Ordering::Relaxed) {
        return;
    }
    let kept = with(|w| w.read.contains(doc_id).then(|| w.of(doc_id)));
    if let Some(kept) = kept {
        library.set_popups(doc_id, &kept.iter().filter_map(|k| serde_json::to_value(k).ok()).collect::<Vec<_>>());
    }
}

fn read_kept(library: &Library, doc_id: &str) {
    if with(|w| w.read.contains(doc_id)) {
        return;
    }
    let saved: Vec<Kept> = library.popups(doc_id).into_iter().filter_map(|v| serde_json::from_value(v).ok()).collect();
    with(|w| {
        if w.read.insert(doc_id.into()) {
            w.asleep.extend(saved.into_iter().map(|k| (doc_id.to_string(), k)));
        }
    });
}

/// Opens the pieces of a paper where they stood.
fn wake(app: &tauri::AppHandle, library: &Library, owner: &str, doc_id: &str) {
    read_kept(library, doc_id);
    let up = with(|w| w.wake(doc_id));
    if up.is_empty() {
        return;
    }
    let screens: Vec<Place> = app.available_monitors().unwrap_or_default().iter().map(screen_of).collect();
    let here = app.get_webview_window(owner).and_then(|w| w.current_monitor().ok().flatten()).map(|m| screen_of(&m));
    for mut kept in up {
        if let Some(here) = here.or(screens.first().copied()) {
            kept.place = back_on(kept.place, &screens, here);
        }
        if show_piece(app, owner, doc_id, kept.clone(), true).is_err() {
            with(|w| w.asleep.push((doc_id.into(), kept)));
        }
    }
}

/// `open`: the papers `owner` has in its tabs now; `shown`: those on screen.
pub fn keep(app: &tauri::AppHandle, library: &Library, owner: &str, open: &[String], shown: &[String]) {
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    // The tabs may not have heard yet that a paper goes on under another ID.
    let now = |ids: &[String]| -> Vec<String> { ids.iter().map(|id| library.current_id(id)).collect() };
    let (open, shown) = (now(open), now(shown));
    let (notes, pieces) = with(|w| (w.notes_left(owner, &open), w.put_away(owner, &shown)));
    close_notes(app, notes);
    put_out(app, library, pieces);
    for id in &shown {
        wake(app, library, owner, id);
    }
}

/// They save what was written, then close themselves.
fn close_notes(app: &tauri::AppHandle, notes: Vec<String>) {
    for label in notes {
        let _ = app.emit_to(&label, "close-note", ());
    }
}

/// Closes the windows of pieces that were put away.
fn put_out(app: &tauri::AppHandle, library: &Library, pieces: Vec<(String, String)>) {
    let papers: HashSet<&String> = pieces.iter().map(|(_, id)| id).collect();
    papers.into_iter().for_each(|id| remember(library, id));
    for (label, _) in &pieces {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.destroy();
        }
    }
}

/// Changes what is kept of a piece; true when there is one by that name.
fn change(label: &str, f: impl FnOnce(&mut Kept)) -> bool {
    with(|w| w.all.iter_mut().find(|s| s.label == label).and_then(|s| s.kept.as_mut()).map(f)).is_some()
}

/// A piece's window was moved, or its size changed.
pub fn moved(app: &tauri::AppHandle, label: &str) {
    if !label.starts_with("paper-piece-") {
        return;
    }
    if let Some(place) = app.get_webview_window(label).as_ref().and_then(place_of) {
        change(label, |k| k.place = place);
    }
}

/// A piece's window is left: where it stands is written down.
pub fn rested(app: &tauri::AppHandle, library: &std::sync::Arc<crate::AppState>, label: &str) {
    if !label.starts_with("paper-piece-") {
        return;
    }
    moved(app, label);
    let Some(doc_id) = with(|w| w.all.iter().find(|s| s.label == label).map(|s| s.doc_id.clone())) else { return };
    let state = library.clone();
    std::thread::spawn(move || remember(&state.library, &doc_id));
}

/// Its window was closed by the reader, so the piece is forgotten.
pub fn closed(state: &std::sync::Arc<crate::AppState>, label: &str) {
    let doc_id = with(|w| {
        let i = w.all.iter().position(|s| s.label == label && s.kind == Kind::Piece)?;
        Some(w.all.remove(i).doc_id)
    });
    if let Some(doc_id) = doc_id {
        let state = state.clone();
        std::thread::spawn(move || remember(&state.library, &doc_id));
    }
}

/// The piece has its content: `height` is what it takes. A new one gets that height, up to what the screen has.
pub fn ready(piece: &WebviewWindow, height: Option<f64>) {
    if let (Some(height), Some(now)) = (height, place_of(piece)) {
        let screen = piece.current_monitor().ok().flatten().map(|m| screen_of(&m));
        let want = Place { height: height.max(120.0), ..now };
        let p = screen.map_or(want, |s| fit(want, s, 0.85));
        let _ = piece.set_size(tauri::LogicalSize::new(p.width, p.height));
        let _ = piece.set_position(tauri::LogicalPosition::new(p.x, p.y));
        change(piece.label(), |k| k.place = p);
    }
    if !piece.is_visible().unwrap_or(false) {
        let _ = piece.show();
    }
}

pub fn set_on_top(piece: &WebviewWindow, library: &Library, on_top: bool) -> Result<(), String> {
    piece.set_always_on_top(on_top).map_err(|e| e.to_string())?;
    change(piece.label(), |k| k.on_top = on_top);
    if let Some(id) = with(|w| w.all.iter().find(|s| s.label == piece.label()).map(|s| s.doc_id.clone())) {
        remember(library, &id);
    }
    Ok(())
}

/// The app is about to end; what closes from here on was not closed by the reader.
pub fn leaving(library: &Library) {
    let papers: HashSet<String> = with(|w| w.all.iter().filter(|s| s.kept.is_some()).map(|s| s.doc_id.clone()).collect());
    papers.iter().for_each(|id| remember(library, id));
    LEAVING.store(true, Ordering::Relaxed);
}

/// A window is gone: it is forgotten, and its own go with it.
pub fn window_gone(app: &tauri::AppHandle, state: &std::sync::Arc<crate::AppState>, label: &str) {
    let (notes, pieces) = with(|w| {
        w.all.retain(|s| s.label != label);
        (w.notes_left(label, &[]), w.put_away(label, &[]))
    });
    if !notes.is_empty() || !pieces.is_empty() {
        // Not from within the event loop, which is still busy with the window that went.
        let (app, state) = (app.clone(), state.clone());
        std::thread::spawn(move || {
            close_notes(&app, notes);
            put_out(&app, &state.library, pieces);
        });
    }
}

/// Papers that go on under another ID keep their windows.
pub fn follow(from: &[String], to: &str) {
    with(|w| {
        w.all.iter_mut().filter(|s| from.contains(&s.doc_id)).for_each(|s| s.doc_id = to.into());
        w.asleep.iter_mut().filter(|(id, _)| from.contains(id)).for_each(|(id, _)| *id = to.into());
    });
}

/// The paper moves from one window to another, and its windows with it.
pub fn hand_over(doc_id: &str, from: &str, to: &str) {
    with(|w| w.all.iter_mut().filter(|s| s.owner == from && s.doc_id == doc_id).for_each(|s| s.owner = to.into()));
}

/// Shows where a piece is in its paper, in the window that has the paper.
pub fn go_to(piece: &WebviewWindow, from: &str) -> Result<(), String> {
    let s = with(|w| w.all.iter().find(|s| s.label == piece.label()).cloned()).ok_or("The paper is closed")?;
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
        assert_eq!(fit(there, screen, 0.85), there);
        let far = fit(Place { x: 9000.0, y: 9000.0, width: 300.0, height: 200.0 }, screen, 0.85);
        assert_eq!((far.x, far.y), (2440.0 - 300.0 - EDGE, 600.0 - 200.0 - EDGE));
        let big = fit(Place { x: 0.0, y: -900.0, width: 5000.0, height: 5000.0 }, screen, 0.85);
        assert_eq!((big.x, big.y, big.width), (1440.0 + EDGE, -200.0 + TOP, 1000.0 - 2.0 * EDGE));
        assert!(big.height < 700.0);
        // One that was open before comes back as it was, unless its screen is gone.
        let laptop = Place { x: 0.0, y: 0.0, width: 1440.0, height: 900.0 };
        let left = Place { x: 2300.0, y: 100.0, width: 260.0, height: 700.0 };
        assert_eq!(back_on(left, &[laptop, screen], laptop), left);
        assert_eq!(back_on(left, &[laptop], laptop).x, 1440.0 - 260.0 - EDGE);
    }

    fn kept(label: &str) -> Kept {
        Kept { piece: serde_json::json!({ "label": label }), place: Place { x: 1.0, y: 2.0, width: 300.0, height: 200.0 }, on_top: true }
    }
    fn satellite(label: &str, owner: &str, doc: &str, piece: bool) -> Satellite {
        Satellite { label: label.into(), kind: if piece { Kind::Piece } else { Kind::Note }, owner: owner.into(), doc_id: doc.into(), kept: piece.then(|| kept(label)) }
    }

    #[test]
    fn pieces_are_there_while_their_paper_is_shown() {
        let mut w = Windows { all: vec![satellite("a", "main", "one", true), satellite("b", "main", "two", true), satellite("c", "paper-1", "one", true)], ..Default::default() };
        // The tab with paper two is picked.
        assert_eq!(w.put_away("main", &["two".into()]), [("a".to_string(), "one".to_string())]);
        assert_eq!(w.all.len(), 2);
        // Nothing is forgotten: another window still shows one piece, the other is put away.
        assert_eq!(w.of("one").len(), 2);
        assert_eq!(w.wake("one"), [kept("a")]);
        assert!(w.wake("one").is_empty() && w.wake("two").is_empty());
        assert_eq!(w.put_away("paper-1", &[]).len(), 1);
    }

    #[test]
    fn notes_stay_as_long_as_their_paper_has_a_tab() {
        let mut w = Windows { all: vec![satellite("n", "main", "one", false)], ..Default::default() };
        assert!(w.put_away("main", &[]).is_empty());
        assert!(w.notes_left("main", &["one".into()]).is_empty());
        assert_eq!(w.notes_left("main", &["two".into()]), ["n"]);
    }

    #[test]
    fn a_piece_is_kept_without_its_pictures() {
        let k = kept("Figure 3");
        let v = serde_json::to_value(&k).unwrap();
        assert_eq!(v["onTop"], true);
        assert_eq!(serde_json::from_value::<Kept>(v).unwrap(), k);
    }
}
