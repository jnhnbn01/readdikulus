//! Native macOS PDFKit PDF extractor fallback.
//!
//! Pure-Rust `pdf-extract` can panic or fail (`InvalidContentStream`, unusual CMap/Type3 fonts,
//! malformed figure XObjects) on many real-world academic PDFs (IEEE, CVPR, Springer, Elsevier).
//! On macOS, Apple's built-in `PDFKit.framework` handles virtually every PDF Preview.app can open
//! and provides exact PDF page coordinates for both `layout::items` and Zotero `PdfMap`.

use crate::layout::{Glyph, Page};

pub struct ExtractedPdf {
    pub pages: Vec<Page>,
    pub plain_text: String,
}

mod imp {
    use super::*;
    use std::ffi::c_void;

    type PageCb = extern "C" fn(*mut c_void, f64, f64);
    type GlyphCb = extern "C" fn(*mut c_void, f64, f64, f64, f64, *const u8, usize);
    type SpaceCb = extern "C" fn(*mut c_void);
    type TextCb = extern "C" fn(*mut c_void, *const u8, usize);
    type BytesCb = extern "C" fn(*mut c_void, *const u8, usize);

    unsafe extern "C" {
        fn openpaper_pdfkit_extract(
            bytes: *const u8,
            len: usize,
            ctx: *mut c_void,
            page_cb: PageCb,
            glyph_cb: GlyphCb,
            space_cb: SpaceCb,
            text_cb: TextCb,
        ) -> i32;
        fn openpaper_pdfkit_first_page_text(
            bytes: *const u8,
            len: usize,
            ctx: *mut c_void,
            text_cb: TextCb,
        ) -> i32;
        fn openpaper_pdfview_open(
            ns_window: *mut c_void,
            path_utf8: *const std::ffi::c_char,
            x: f64,
            y: f64,
            w: f64,
            h: f64,
            dark: i32,
        ) -> i32;
        fn openpaper_pdfview_set_frame(
            ns_window: *mut c_void,
            x: f64,
            y: f64,
            w: f64,
            h: f64,
            hidden: i32,
            dark: i32,
        );
        fn openpaper_pdfview_zoom(ns_window: *mut c_void, action: i32);
        fn openpaper_pdfview_close(ns_window: *mut c_void);
        fn openpaper_pdfview_get_selection(
            ns_window: *mut c_void,
            clear_after: i32,
            ctx: *mut c_void,
            text_cb: TextCb,
        ) -> i32;
        fn openpaper_pdfview_set_annotations(
            ns_window: *mut c_void,
            json_utf8: *const std::ffi::c_char,
        );
        fn openpaper_pdfview_find(
            ns_window: *mut c_void,
            needles_json: *const std::ffi::c_char,
        ) -> i32;
        fn openpaper_pdfview_visible_text(
            ns_window: *mut c_void,
            ctx: *mut c_void,
            text_cb: TextCb,
        ) -> i32;
        fn openpaper_pdfkit_render_crop(
            pdf_bytes: *const u8,
            pdf_len: usize,
            page_index: usize,
            crop_x: f64,
            crop_y: f64,
            crop_w: f64,
            crop_h: f64,
            scale: f64,
            ctx: *mut c_void,
            bytes_cb: BytesCb,
        ) -> i32;
    }

    extern "C" fn on_page(ctx: *mut c_void, width: f64, height: f64) {
        let out = unsafe { &mut *(ctx as *mut ExtractedPdf) };
        out.pages.push(Page {
            width,
            height,
            glyphs: Vec::new(),
        });
    }

    extern "C" fn on_glyph(
        ctx: *mut c_void,
        x: f64,
        y: f64,
        end: f64,
        size: f64,
        ptr: *const u8,
        len: usize,
    ) {
        if ptr.is_null() || len == 0 || !x.is_finite() || !y.is_finite() || !end.is_finite() || !size.is_finite() {
            return;
        }
        let out = unsafe { &mut *(ctx as *mut ExtractedPdf) };
        let Some(page) = out.pages.last_mut() else {
            return;
        };
        let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
        let Ok(text) = std::str::from_utf8(slice) else {
            return;
        };
        if text.trim().is_empty() {
            return;
        }
        let seq = page.glyphs.len();
        page.glyphs.push(Glyph {
            x,
            y,
            end,
            size,
            text: text.to_string(),
            accent: None,
            seq,
            space_after: false,
        });
    }

    extern "C" fn on_space(ctx: *mut c_void) {
        let out = unsafe { &mut *(ctx as *mut ExtractedPdf) };
        if let Some(g) = out.pages.last_mut().and_then(|p| p.glyphs.last_mut()) {
            g.space_after = true;
        }
    }

    extern "C" fn on_text(ctx: *mut c_void, ptr: *const u8, len: usize) {
        if ptr.is_null() || len == 0 {
            return;
        }
        let out = unsafe { &mut *(ctx as *mut ExtractedPdf) };
        let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
        if let Ok(s) = std::str::from_utf8(slice) {
            if !out.plain_text.is_empty() {
                out.plain_text.push_str("\n\n");
            }
            out.plain_text.push_str(s);
        }
    }

    extern "C" fn on_first_page_text(ctx: *mut c_void, ptr: *const u8, len: usize) {
        if ptr.is_null() || len == 0 {
            return;
        }
        let out = unsafe { &mut *(ctx as *mut String) };
        let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
        if let Ok(s) = std::str::from_utf8(slice) {
            out.push_str(s);
        }
    }

    pub fn first_page_text(bytes: &[u8]) -> Option<String> {
        if bytes.is_empty() {
            return None;
        }
        let mut out = String::new();
        let ok = unsafe {
            openpaper_pdfkit_first_page_text(
                bytes.as_ptr(),
                bytes.len(),
                (&mut out as *mut String).cast::<c_void>(),
                on_first_page_text,
            )
        };
        (ok != 0 && !out.is_empty()).then_some(out)
    }

    pub fn extract(bytes: &[u8]) -> Option<ExtractedPdf> {
        if bytes.is_empty() {
            return None;
        }
        let mut out = ExtractedPdf {
            pages: Vec::new(),
            plain_text: String::new(),
        };
        let ok = unsafe {
            openpaper_pdfkit_extract(
                bytes.as_ptr(),
                bytes.len(),
                (&mut out as *mut ExtractedPdf).cast::<c_void>(),
                on_page,
                on_glyph,
                on_space,
                on_text,
            )
        };
        (ok != 0).then_some(out)
    }

    pub fn pdfview_open(
        window: &tauri::WebviewWindow,
        path: &std::path::Path,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        dark: bool,
    ) -> Result<usize, String> {
        let c_path = std::ffi::CString::new(path.to_string_lossy().as_bytes())
            .map_err(|_| "Invalid PDF path".to_string())?;
        let win = window.clone();
        let (tx, rx) = std::sync::mpsc::sync_channel::<Result<usize, String>>(1);
        window
            .run_on_main_thread(move || {
                let res = match win.ns_window() {
                    Ok(ns_win) => {
                        let count = unsafe {
                            openpaper_pdfview_open(
                                ns_win,
                                c_path.as_ptr(),
                                x,
                                y,
                                w,
                                h,
                                i32::from(dark),
                            )
                        };
                        if count > 0 {
                            Ok(count as usize)
                        } else {
                            Err("Couldn't open PDF in native viewer".into())
                        }
                    }
                    Err(_) => Err("Window unavailable".into()),
                };
                let _ = tx.send(res);
            })
            .map_err(|_| "Couldn't schedule native PDF viewer".to_string())?;
        rx.recv()
            .map_err(|_| "Native PDF viewer did not respond".to_string())?
    }

    pub fn pdfview_set_frame(
        window: &tauri::WebviewWindow,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        hidden: bool,
        dark: bool,
    ) {
        let win = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(ns_win) = win.ns_window() {
                unsafe {
                    openpaper_pdfview_set_frame(
                        ns_win,
                        x,
                        y,
                        w,
                        h,
                        i32::from(hidden),
                        i32::from(dark),
                    );
                }
            }
        });
    }

    pub fn pdfview_zoom(window: &tauri::WebviewWindow, action: i32) {
        let win = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(ns_win) = win.ns_window() {
                unsafe {
                    openpaper_pdfview_zoom(ns_win, action);
                }
            }
        });
    }

    pub fn pdfview_close(window: &tauri::WebviewWindow) {
        let win = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(ns_win) = win.ns_window() {
                unsafe {
                    openpaper_pdfview_close(ns_win);
                }
            }
        });
    }

    pub fn pdfview_get_selection(
        window: &tauri::WebviewWindow,
        clear_after: bool,
    ) -> Result<Option<String>, String> {
        let win = window.clone();
        let (tx, rx) = std::sync::mpsc::sync_channel::<Option<String>>(1);
        window
            .run_on_main_thread(move || {
                let mut out = String::new();
                let res = match win.ns_window() {
                    Ok(ns_win) => {
                        let ok = unsafe {
                            openpaper_pdfview_get_selection(
                                ns_win,
                                i32::from(clear_after),
                                (&mut out as *mut String).cast::<c_void>(),
                                on_first_page_text,
                            )
                        };
                        (ok != 0 && !out.is_empty()).then_some(out)
                    }
                    Err(_) => None,
                };
                let _ = tx.send(res);
            })
            .map_err(|_| "Couldn't read native PDF selection".to_string())?;
        rx.recv()
            .map_err(|_| "Native PDF viewer did not respond".to_string())
    }

    /// Runs `f` with the window's NSWindow on the main thread and waits for its answer.
    fn on_main<T: Send + 'static>(
        window: &tauri::WebviewWindow,
        f: impl FnOnce(*mut c_void) -> T + Send + 'static,
        fallback: T,
    ) -> Result<T, String> {
        let win = window.clone();
        let (tx, rx) = std::sync::mpsc::sync_channel::<T>(1);
        window
            .run_on_main_thread(move || {
                let res = match win.ns_window() {
                    Ok(ns_win) => f(ns_win),
                    Err(_) => fallback,
                };
                let _ = tx.send(res);
            })
            .map_err(|_| "Native PDF viewer did not respond".to_string())?;
        rx.recv_timeout(std::time::Duration::from_secs(8))
            .map_err(|_| "Native PDF viewer did not respond".to_string())
    }

    pub fn pdfview_find(window: &tauri::WebviewWindow, needles_json: String) -> Result<u32, String> {
        let c_json = std::ffi::CString::new(needles_json).map_err(|_| "Bad search text".to_string())?;
        on_main(
            window,
            move |ns_win| unsafe { openpaper_pdfview_find(ns_win, c_json.as_ptr()).max(0) as u32 },
            0,
        )
    }

    pub fn pdfview_visible_text(window: &tauri::WebviewWindow) -> Result<Option<String>, String> {
        on_main(
            window,
            |ns_win| {
                let mut out = String::new();
                let ok = unsafe {
                    openpaper_pdfview_visible_text(
                        ns_win,
                        (&mut out as *mut String).cast::<c_void>(),
                        on_first_page_text,
                    )
                };
                (ok != 0 && !out.is_empty()).then_some(out)
            },
            None,
        )
    }

    pub fn pdfview_set_annotations(window: &tauri::WebviewWindow, json: String) {
        let Ok(c_json) = std::ffi::CString::new(json) else {
            return;
        };
        let win = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(ns_win) = win.ns_window() {
                unsafe {
                    openpaper_pdfview_set_annotations(ns_win, c_json.as_ptr());
                }
            }
        });
    }

    extern "C" fn on_bytes(ctx: *mut c_void, ptr: *const u8, len: usize) {
        if ptr.is_null() || len == 0 {
            return;
        }
        let out = unsafe { &mut *(ctx as *mut Vec<u8>) };
        let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
        out.extend_from_slice(slice);
    }

    pub fn render_crop_jpeg(
        pdf_bytes: &[u8],
        page_index: usize,
        crop_x: f64,
        crop_y: f64,
        crop_w: f64,
        crop_h: f64,
        scale: f64,
    ) -> Option<Vec<u8>> {
        if pdf_bytes.is_empty() {
            return None;
        }
        let mut out = Vec::new();
        let ok = unsafe {
            openpaper_pdfkit_render_crop(
                pdf_bytes.as_ptr(),
                pdf_bytes.len(),
                page_index,
                crop_x,
                crop_y,
                crop_w,
                crop_h,
                scale,
                (&mut out as *mut Vec<u8>).cast::<c_void>(),
                on_bytes,
            )
        };
        (ok != 0 && !out.is_empty()).then_some(out)
    }
}

/// Fast plain-text read of page 1 only (used to detect an embedded `arXiv:` ID without parsing
/// every page's glyphs).
pub fn first_page_text(bytes: &[u8]) -> Option<String> {
    imp::first_page_text(bytes)
}

/// Extracts pages (with glyph bounding boxes) and plain text using macOS PDFKit.
/// Returns `None` on non-macOS platforms or when the PDF cannot be opened.
pub fn extract(bytes: &[u8]) -> Option<ExtractedPdf> {
    imp::extract(bytes)
}

/// Opens a PDF file inside an embedded native macOS `PDFView` positioned at `(x, y, w, h)` in window points.
pub fn pdfview_open(
    window: &tauri::WebviewWindow,
    path: &std::path::Path,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    dark: bool,
) -> Result<usize, String> {
    imp::pdfview_open(window, path, x, y, w, h, dark)
}

/// Updates the embedded native `PDFView` frame, visibility, and background theme.
pub fn pdfview_set_frame(
    window: &tauri::WebviewWindow,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    hidden: bool,
    dark: bool,
) {
    imp::pdfview_set_frame(window, x, y, w, h, hidden, dark)
}

/// Adjusts zoom on the embedded native `PDFView` (`1` = zoom in, `-1` = zoom out, `0` = fit width).
pub fn pdfview_zoom(window: &tauri::WebviewWindow, action: i32) {
    imp::pdfview_zoom(window, action)
}

/// Closes and removes the embedded native `PDFView` from the window.
pub fn pdfview_close(window: &tauri::WebviewWindow) {
    imp::pdfview_close(window)
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PdfSelection {
    pub text: String,
    pub page_index: usize,
    pub page_label: String,
    pub rects: Vec<[f64; 4]>,
    /// Line rectangles on the following page when the selection runs over a page break.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub next_page_rects: Vec<[f64; 4]>,
}

/// Reads the user's current text selection from the embedded native `PDFView`.
pub fn pdfview_get_selection(
    window: &tauri::WebviewWindow,
    clear_after: bool,
) -> Result<Option<PdfSelection>, String> {
    let Some(json) = imp::pdfview_get_selection(window, clear_after)? else {
        return Ok(None);
    };
    serde_json::from_str(&json)
        .map(Some)
        .map_err(|_| "Couldn't parse PDF selection".to_string())
}

/// Scrolls the embedded `PDFView` to the first phrase of `needles` found in the PDF; returns its
/// 1-based page, or 0 when none matched.
pub fn pdfview_find(window: &tauri::WebviewWindow, needles: &[String]) -> Result<u32, String> {
    let json = serde_json::to_string(needles).map_err(|_| "Bad search text".to_string())?;
    imp::pdfview_find(window, json)
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PdfVisibleText {
    pub page_index: usize,
    pub text: String,
}

/// Text from the top of the visible part of the embedded `PDFView`, for syncing the reader to it.
pub fn pdfview_visible_text(window: &tauri::WebviewWindow) -> Result<Option<PdfVisibleText>, String> {
    let Some(json) = imp::pdfview_visible_text(window)? else {
        return Ok(None);
    };
    serde_json::from_str(&json)
        .map(Some)
        .map_err(|_| "Couldn't read the PDF page".to_string())
}

/// Syncs highlight/underline overlay annotations onto the embedded native `PDFView`.
pub fn pdfview_set_annotations(
    window: &tauri::WebviewWindow,
    anns: &[crate::annotations::Annotation],
) {
    let items: Vec<serde_json::Value> = anns
        .iter()
        .filter(|a| {
            matches!(
                a.annotation_type,
                crate::annotations::AnnotationType::Highlight
                    | crate::annotations::AnnotationType::Underline
            )
        })
        .flat_map(|a| {
            let mut out = Vec::new();
            let Some(pos) = a.position.as_ref() else { return out };
            let mut push = |page: usize, rects: Option<&Vec<[f64; 4]>>| {
                if let Some(rects) = rects.filter(|r| !r.is_empty()) {
                    out.push(serde_json::json!({
                        "type": a.annotation_type.as_str(),
                        "color": a.color,
                        "pageIndex": page,
                        "rects": rects,
                    }));
                }
            };
            push(pos.page_index, pos.rects.as_ref());
            // The part of a highlight that runs onto the next page.
            push(pos.page_index + 1, pos.next_page_rects.as_ref());
            out
        })
        .collect();
    if let Ok(json) = serde_json::to_string(&items) {
        imp::pdfview_set_annotations(window, json);
    }
}

/// Renders a top-down crop rectangle `(x, y, w, h)` in PDF points from `page_index` to a trimmed JPEG.
pub fn render_crop_jpeg(
    pdf_bytes: &[u8],
    page_index: usize,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    scale: f64,
) -> Option<Vec<u8>> {
    imp::render_crop_jpeg(pdf_bytes, page_index, x, y, w, h, scale)
}

#[derive(Clone, Debug)]
struct VisualLine {
    x0: f64,
    x1: f64,
    y_top: f64,
    y_bot: f64,
    y_mid: f64,
    text: String,
    word_count: usize,
}

fn page_visual_lines(page: &Page) -> Vec<VisualLine> {
    let mut glyphs: Vec<&Glyph> = page.glyphs.iter().collect();
    glyphs.sort_by(|a, b| {
        a.y.total_cmp(&b.y)
            .then_with(|| a.x.total_cmp(&b.x))
    });
    let mut groups: Vec<Vec<&Glyph>> = Vec::new();
    for g in glyphs {
        if let Some(last) = groups.last_mut() {
            let ref_y = last[0].y;
            let tol = (last[0].size * 0.45).clamp(2.5, 5.5);
            if (g.y - ref_y).abs() <= tol {
                last.push(g);
                continue;
            }
        }
        groups.push(vec![g]);
    }
    let mut lines = Vec::new();
    for mut grp in groups {
        // Preserve PDFKit's native `selectionsByLine` reading order (`seq`) within each visual line
        // so justified-line glyph bounds never scramble leading/trailing characters across words.
        grp.sort_by_key(|g| g.seq);
        let mut segments: Vec<Vec<&Glyph>> = Vec::new();
        for g in grp {
            if let Some(seg) = segments.last_mut() {
                let prev = seg.last().unwrap();
                let col_gap = (prev.size * 2.4).max(18.0);
                // Split across 2-column gutters (large forward x jump or reading-order seq jump).
                if g.seq > prev.seq + 4 || (g.x - prev.end > col_gap && g.x > prev.x) {
                    segments.push(vec![g]);
                    continue;
                }
                seg.push(g);
            } else {
                segments.push(vec![g]);
            }
        }
        for seg in segments {
            let mut x0 = f64::INFINITY;
            let mut x1 = f64::NEG_INFINITY;
            let mut y_top = f64::INFINITY;
            let mut y_bot = f64::NEG_INFINITY;
            let mut text = String::new();
            let mut prev_end = f64::NEG_INFINITY;
            for g in &seg {
                if g.x < x0 {
                    x0 = g.x;
                }
                if g.end > x1 {
                    x1 = g.end;
                }
                let gt = g.y - g.size * 0.85;
                let gb = g.y + g.size * 0.25;
                if gt < y_top {
                    y_top = gt;
                }
                if gb > y_bot {
                    y_bot = gb;
                }
                if !text.is_empty() && prev_end.is_finite() && (g.x - prev_end) > g.size * 0.22 {
                    text.push(' ');
                }
                text.push_str(&g.text);
                if g.space_after && !text.ends_with(' ') {
                    text.push(' ');
                }
                prev_end = g.end;
            }
            let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
            if clean.is_empty() {
                continue;
            }
            let word_count = clean.split_whitespace().count();
            lines.push(VisualLine {
                x0,
                x1,
                y_top,
                y_bot,
                y_mid: (y_top + y_bot) * 0.5,
                text: clean,
                word_count,
            });
        }
    }
    lines.sort_by(|a, b| a.y_mid.total_cmp(&b.y_mid).then_with(|| a.x0.total_cmp(&b.x0)));
    lines
}

/// Extracts a normalized figure label token (e.g. `"2"`, `"a3"`, `"s1"`, `"2.1"`) from
/// `"Figure 2: ..."`, `"Figure 2. ..."`, `"Figure 2.Sample..."`, or `"Fig. A3."`.
fn parse_figure_label(text: &str) -> Option<(String, String)> {
    let trimmed = text
        .trim()
        .trim_start_matches(['*', '_', '`'])
        .trim();
    let lower = trimmed.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("figure")
        .or_else(|| lower.strip_prefix("fig."))
        .or_else(|| lower.strip_prefix("fig "))?;
    let rest = rest.trim_start_matches(['.', ' ', '\u{00a0}']);
    let bytes = rest.as_bytes();
    let mut i = 0usize;
    // Optional single appendix letter prefix like "a3" or "s1" (only when followed by a digit or dot+digit).
    if i < bytes.len() && bytes[i].is_ascii_alphabetic() {
        let next = bytes.get(i + 1).copied();
        let next2 = bytes.get(i + 2).copied();
        if next.is_some_and(|b| b.is_ascii_digit())
            || (next == Some(b'.') && next2.is_some_and(|b| b.is_ascii_digit()))
        {
            i += 1;
            if bytes.get(i) == Some(&b'.') {
                i += 1;
            }
        }
    }
    let digit_start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == digit_start {
        return None;
    }
    // Optional sub-number like "2.1" or "2-1" (only when followed by a digit, never swallowing prose after '.').
    if i + 1 < bytes.len()
        && matches!(bytes[i], b'.' | b'-')
        && bytes[i + 1].is_ascii_digit()
    {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
    }
    let num = rest[..i].replace('.', "");
    let after = rest[i..].trim_start_matches([':', '.', ' ', '\u{00a0}', '-', '—']);
    Some((num, after.to_string()))
}

fn norm_words(s: &str) -> Vec<String> {
    s.to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| w.len() >= 3)
        .map(String::from)
        .collect()
}

fn line_looks_like_body_prose(line: &VisualLine, pw: f64) -> bool {
    let width_ratio = (line.x1 - line.x0) / pw.max(1.0);
    if line.word_count >= 9 && width_ratio > 0.34 {
        return true;
    }
    if line.word_count >= 7 && width_ratio > 0.38 {
        return true;
    }
    // Check if it looks like another Figure/Table caption.
    if parse_figure_label(&line.text).is_some() {
        return true;
    }
    let lower = line.text.to_ascii_lowercase();
    lower.starts_with("table ") && line.word_count >= 3
}

/// Locates each missing figure's caption in `pdf_bytes`, crops the visual figure region using
/// Apple PDFKit, and returns `block_index -> "data:image/jpeg;base64,..."`.
pub fn extract_figure_images_by_captions(
    pdf_bytes: &[u8],
    targets: &[(usize, String)],
) -> std::collections::HashMap<usize, String> {
    use base64::Engine;
    let mut out = std::collections::HashMap::new();
    if targets.is_empty() || pdf_bytes.is_empty() {
        return out;
    }
    let Some(extracted) = extract(pdf_bytes) else {
        return out;
    };
    let page_lines: Vec<Vec<VisualLine>> = extracted
        .pages
        .iter()
        .map(page_visual_lines)
        .collect();

    for (block_idx, caption_text) in targets {
        let Some((want_num, after)) = parse_figure_label(caption_text) else {
            continue;
        };
        let want_words: Vec<String> = norm_words(&after).into_iter().take(10).collect();

        // Find the best matching caption start line across all pages.
        let mut best: Option<(usize, usize, usize)> = None; // (page_idx, line_idx, score)
        for (p_idx, lines) in page_lines.iter().enumerate() {
            for (l_idx, line) in lines.iter().enumerate() {
                let Some((got_num, _)) = parse_figure_label(&line.text) else {
                    continue;
                };
                if got_num != want_num {
                    continue;
                }
                let mut snippet = line.text.clone();
                for next in lines.iter().skip(l_idx + 1) {
                    if next.y_top - line.y_bot > 55.0 {
                        break;
                    }
                    if next.x1 < line.x0 - 24.0 || next.x0 > line.x1 + 24.0 {
                        continue;
                    }
                    snippet.push(' ');
                    snippet.push_str(&next.text);
                }
                let got_words: std::collections::HashSet<String> =
                    norm_words(&snippet).into_iter().collect();
                let score = want_words.iter().filter(|w| got_words.contains(*w)).count();
                let min_need = if want_words.len() >= 3 { 2 } else { 0 };
                if score >= min_need && best.is_none_or(|b| score > b.2) {
                    best = Some((p_idx, l_idx, score));
                }
            }
        }
        let Some((p_idx, cap_start_idx, _)) = best else {
            continue;
        };
        let page = &extracted.pages[p_idx];
        let pw = page.width;
        let ph = page.height;
        let lines = &page_lines[p_idx];
        let cap_first = &lines[cap_start_idx];

        // Measure full caption extent (spans consecutive tightly-spaced lines).
        let mut cap_x0 = cap_first.x0;
        let mut cap_x1 = cap_first.x1;
        let cap_y0 = cap_first.y_top;
        let mut cap_y1 = cap_first.y_bot;
        for next in lines.iter().skip(cap_start_idx + 1).take(8) {
            if next.y_top - cap_y1 > 10.0 {
                break;
            }
            // Stop if next line jumps to a different column.
            if next.x0 > cap_x1 + 30.0 || next.x1 < cap_x0 - 30.0 {
                break;
            }
            cap_x0 = cap_x0.min(next.x0);
            cap_x1 = cap_x1.max(next.x1);
            cap_y1 = next.y_bot;
        }

        // Determine horizontal bounds (full width vs single column).
        let cap_w = cap_x1 - cap_x0;
        let cap_center = (cap_x0 + cap_x1) * 0.5;
        let is_full_width = cap_w > 0.50 * pw || (cap_x0 < 0.45 * pw && cap_x1 > 0.55 * pw);
        let (crop_x0, crop_x1) = if is_full_width {
            (0.03 * pw, 0.97 * pw)
        } else if cap_center < 0.50 * pw {
            (0.03 * pw, 0.51 * pw)
        } else {
            (0.49 * pw, 0.97 * pw)
        };

        // Determine vertical bounds above the caption (stopping below any body prose or running header).
        let overlapping_above: Vec<&VisualLine> = lines
            .iter()
            .filter(|l| {
                l.y_bot <= cap_y0 - 2.0
                    && l.x1 > crop_x0 + 8.0
                    && l.x0 < crop_x1 - 8.0
            })
            .collect();

        let top_margin = 0.035 * ph;
        let mut fig_y0 = top_margin;
        let mut prev_top = cap_y0;
        let mut seen_graphic_gap = false;

        for line in overlapping_above.iter().rev() {
            let gap = prev_top - line.y_bot;
            if gap >= 38.0 {
                seen_graphic_gap = true;
            }
            // Running page header near very top edge.
            if line.y_top < 0.06 * ph && line.word_count <= 14 {
                fig_y0 = (line.y_bot + 4.0).max(top_margin);
                break;
            }
            if line_looks_like_body_prose(line, pw) {
                fig_y0 = (line.y_bot + 4.0).max(top_margin);
                break;
            }
            // If we already passed a large graphic gap and then hit a large gap above figure labels,
            // stop before jumping into unrelated upper content.
            if seen_graphic_gap && gap >= 26.0 && (prev_top - cap_y0).abs() > 80.0 {
                fig_y0 = (line.y_bot + 4.0).max(top_margin);
                break;
            }
            prev_top = line.y_top;
        }

        let mut fig_y1 = (cap_y0 - 3.0).max(fig_y0);

        // Fallback: if there's almost no vertical space above the caption (< 55pt), the figure may be BELOW the caption.
        if fig_y1 - fig_y0 < 55.0 {
            let below_start = cap_y1 + 3.0;
            let mut below_end = 0.95 * ph;
            for line in lines.iter().filter(|l| {
                l.y_top >= below_start + 35.0
                    && l.x1 > crop_x0 + 8.0
                    && l.x0 < crop_x1 - 8.0
            }) {
                if line_looks_like_body_prose(line, pw) {
                    below_end = (line.y_top - 4.0).max(below_start);
                    break;
                }
            }
            if below_end - below_start >= 60.0 {
                fig_y0 = below_start;
                fig_y1 = below_end;
            }
        }

        if fig_y1 - fig_y0 < 40.0 {
            continue;
        }
        if let Some(jpeg) = render_crop_jpeg(
            pdf_bytes,
            p_idx,
            crop_x0,
            fig_y0,
            crop_x1 - crop_x0,
            fig_y1 - fig_y0,
            2.2,
        ) {
            let b64 = base64::engine::general_purpose::STANDARD.encode(jpeg);
            out.insert(*block_idx, format!("data:image/jpeg;base64,{b64}"));
        }
    }
    out
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    fn minimal_test_pdf() -> Vec<u8> {
        let mut out = Vec::new();
        let mut offsets = Vec::new();
        out.extend_from_slice(b"%PDF-1.4\n");

        let objs: &[&[u8]] = &[
            b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
            b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
            b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
            b"5 0 obj\n<< /Length 73 >>\nstream\nBT /F1 12 Tf 72 700 Td (Attention is all you need for fast reading.) Tj ET\nendstream\nendobj\n",
        ];
        for obj in objs {
            offsets.push(out.len());
            out.extend_from_slice(obj);
        }
        let xref_pos = out.len();
        out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1).as_bytes());
        for off in offsets {
            out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n",
                objs.len() + 1
            )
            .as_bytes(),
        );
        out
    }

    #[test]
    fn extracts_glyphs_and_text_with_macos_pdfkit() {
        let pdf = minimal_test_pdf();
        let res = extract(&pdf).expect("PDFKit should open minimal PDF");
        assert_eq!(res.pages.len(), 1);
        assert_eq!(res.pages[0].width, 612.0);
        assert_eq!(res.pages[0].height, 792.0);
        assert!(res.plain_text.contains("Attention is all you need"));
        assert!(!res.pages[0].glyphs.is_empty());

        let map = crate::pdfmap::from_pages(&res.pages);
        let loc = crate::pdfmap::find_text_position(&map, "Attention is all you need", None)
            .expect("PdfMap should locate text extracted via PDFKit");
        assert_eq!(loc.position.page_index, 0);
        assert!(loc.position.rects.is_some_and(|r| !r.is_empty()));
    }
}
