//! PDF word-level coordinate map for bidirectional Zotero annotation sync.
//!
//! OpenPaper renders papers as structured HTML blocks, while Zotero stores PDF annotations in
//! PDF bottom-left page coordinates (`pageIndex` + `rects: [[left, bottom, right, top]]`).
//! When a PDF is parsed, we capture each word's PDF bounding box so that:
//! - highlights/underlines/notes created in OpenPaper resolve to accurate Zotero PDF coordinates,
//! - Zotero sticky notes, ink drawings, and image clips without text can be anchored to the
//!   nearest paragraph in OpenPaper.

use crate::layout;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct WordBox {
    /// Word text as extracted from glyphs.
    pub t: String,
    /// Bounding box in PDF bottom-left coordinates: `[left, bottom, right, top]`.
    pub r: [f64; 4],
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PageMap {
    pub page_index: usize,
    pub width: f64,
    pub height: f64,
    pub words: Vec<WordBox>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct PdfMap {
    /// Which reader made it; maps saved by an older one are made again (see [`VERSION`]).
    #[serde(default)]
    pub version: u32,
    pub pages: Vec<PageMap>,
}

/// Raise when words or their boxes come out differently.
/// 1: PDFKit put the boxes of words after a ligature in the wrong place.
pub const VERSION: u32 = 2;

/// Zotero-compatible `annotationPosition` payload.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationPosition {
    pub page_index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rects: Option<Vec<[f64; 4]>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paths: Option<Vec<Vec<f64>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    /// Rectangles on page `page_index + 1` for a highlight that runs over a page break. Zotero
    /// keeps such a highlight as one annotation and draws these on the next page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_page_rects: Option<Vec<[f64; 4]>>,
    /// Text boxes only: the size of the letters in points.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f64>,
    /// Text boxes only: how far the box is turned, in degrees.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation: Option<f64>,
}

/// Resolved Zotero placement for a piece of text.
#[derive(Clone, Debug, PartialEq)]
pub struct LocatedPosition {
    pub position: AnnotationPosition,
    pub page_label: String,
    pub sort_index: String,
}

fn round2(v: f64) -> f64 {
    if !v.is_finite() {
        return 0.0;
    }
    (v * 100.0).round() / 100.0
}

fn safe_clamp(v: f64, lo: f64, hi: f64) -> f64 {
    let lo = if lo.is_finite() { lo } else { 0.0 };
    let hi = if hi.is_finite() { hi } else { lo };
    let (lo, hi) = if lo <= hi { (lo, hi) } else { (hi, lo) };
    if !v.is_finite() {
        return lo;
    }
    v.clamp(lo, hi)
}

/// Builds a [`PdfMap`] from extracted PDF page glyphs.
pub fn from_pages(pages: &[layout::Page]) -> PdfMap {
    let mut out = Vec::with_capacity(pages.len());
    for (page_index, page) in pages.iter().enumerate() {
        let words = extract_words(page);
        out.push(PageMap {
            page_index,
            width: round2(page.width),
            height: round2(page.height),
            words,
        });
    }
    PdfMap { version: VERSION, pages: out }
}

/// Extracts a [`PdfMap`] directly from PDF bytes. Returns `None` if glyphs cannot be read.
pub fn from_pdf_bytes(bytes: &[u8]) -> Option<PdfMap> {
    let owned = bytes.to_vec();
    if let Ok(Ok(text)) = std::panic::catch_unwind(move || crate::pdfread::read(&owned)) {
        let map = from_pages(&text.pages);
        if map.pages.iter().any(|p| !p.words.is_empty()) {
            return Some(map);
        }
    }
    if let Some(extracted) = crate::pdfkit::extract(bytes) {
        let map = from_pages(&extracted.pages);
        if map.pages.iter().any(|p| !p.words.is_empty()) {
            return Some(map);
        }
    }
    None
}

fn extract_words(page: &layout::Page) -> Vec<WordBox> {
    let mut words = Vec::new();
    let mut cur_text = String::new();
    let mut min_x = f64::INFINITY;
    let mut max_end = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut size_sum = 0.0;
    let mut size_n = 0usize;
    let mut prev_end = 0.0;
    let mut prev_y = 0.0;
    let mut prev_space = false;

    let flush = |words: &mut Vec<WordBox>,
                 cur_text: &mut String,
                 min_x: &mut f64,
                 max_end: &mut f64,
                 min_y: &mut f64,
                 max_y: &mut f64,
                 size_sum: &mut f64,
                 size_n: &mut usize| {
        let trimmed = cur_text.trim();
        if !trimmed.is_empty() && *size_n > 0 && min_x.is_finite() && max_end.is_finite() && min_y.is_finite() && max_y.is_finite() {
            let pw = if page.width.is_finite() && page.width > 0.0 {
                page.width
            } else {
                (*max_end).max(1.0)
            };
            let ph = if page.height.is_finite() && page.height > 0.0 {
                page.height
            } else {
                (*max_y).max(1.0)
            };
            let avg_size = (*size_sum / (*size_n as f64)).max(1.0);
            // layout::Glyph.y is baseline measured down from page top; convert back to PDF bottom-left.
            let bottom = safe_clamp(ph - *max_y - 0.22 * avg_size, 0.0, ph);
            let top = safe_clamp(ph - *min_y + 0.85 * avg_size, bottom, ph);
            let left = safe_clamp(*min_x, 0.0, pw);
            let right = safe_clamp(*max_end, left, pw);
            words.push(WordBox {
                t: trimmed.to_string(),
                r: [round2(left), round2(bottom), round2(right), round2(top)],
            });
        }
        cur_text.clear();
        *min_x = f64::INFINITY;
        *max_end = f64::NEG_INFINITY;
        *min_y = f64::INFINITY;
        *max_y = f64::NEG_INFINITY;
        *size_sum = 0.0;
        *size_n = 0;
    };

    for g in &page.glyphs {
        if !g.x.is_finite() || !g.y.is_finite() || !g.end.is_finite() || !g.size.is_finite() {
            continue;
        }
        let split = !cur_text.is_empty()
            && (prev_space
                || (g.y - prev_y).abs() > 0.45 * g.size.max(4.0)
                || g.x - prev_end > 0.20 * g.size.max(4.0)
                || g.x < prev_end - 0.5 * g.size.max(4.0));
        if split {
            flush(
                &mut words,
                &mut cur_text,
                &mut min_x,
                &mut max_end,
                &mut min_y,
                &mut max_y,
                &mut size_sum,
                &mut size_n,
            );
        }
        cur_text.push_str(&g.text);
        if g.x < min_x {
            min_x = g.x;
        }
        if g.end > max_end {
            max_end = g.end;
        }
        if g.y < min_y {
            min_y = g.y;
        }
        if g.y > max_y {
            max_y = g.y;
        }
        size_sum += g.size;
        size_n += 1;
        prev_end = g.end;
        prev_y = g.y;
        prev_space = g.space_after;
    }
    flush(
        &mut words,
        &mut cur_text,
        &mut min_x,
        &mut max_end,
        &mut min_y,
        &mut max_y,
        &mut size_sum,
        &mut size_n,
    );
    words
}

/// Normalizes text into lowercase alphanumeric tokens for resilient PDF↔HTML matching.
fn tokenize(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for c in text.chars() {
        if c.is_alphanumeric() {
            for lc in c.to_lowercase() {
                cur.push(lc);
            }
        } else if !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

struct FlatToken {
    norm: String,
    word_indices: Vec<usize>,
    char_offset: usize,
}

fn flatten_page_tokens(page: &PageMap) -> Vec<FlatToken> {
    let mut tokens = Vec::new();
    let mut char_offset = 0usize;
    let mut i = 0usize;
    while i < page.words.len() {
        let w = &page.words[i];
        // Rejoin line-end hyphenation (e.g., "multi-" + "plicative" -> "multiplicative") while
        // keeping both word indices so the highlight covers both lines.
        if w.t.ends_with('-')
            && !w.t.ends_with("--")
            && w.t.len() > 1
            && i + 1 < page.words.len()
            && page.words[i + 1]
                .t
                .chars()
                .next()
                .is_some_and(|c| c.is_lowercase())
        {
            let combined = format!("{}{}", &w.t[..w.t.len() - 1], page.words[i + 1].t);
            let parts = tokenize(&combined);
            if parts.len() == 1 {
                tokens.push(FlatToken {
                    norm: parts[0].clone(),
                    word_indices: vec![i, i + 1],
                    char_offset,
                });
                char_offset += w.t.len() + page.words[i + 1].t.len() + 1;
                i += 2;
                continue;
            }
        }
        for norm in tokenize(&w.t) {
            tokens.push(FlatToken {
                norm,
                word_indices: vec![i],
                char_offset,
            });
        }
        char_offset += w.t.len() + 1;
        i += 1;
    }
    tokens
}

/// Merges word boxes on the same horizontal line into clean Zotero-style line rectangles.
pub(crate) fn merge_line_rects(rects: &[[f64; 4]]) -> Vec<[f64; 4]> {
    let mut merged: Vec<[f64; 4]> = Vec::new();
    for &r in rects {
        if let Some(last) = merged.last_mut() {
            let last_mid = 0.5 * (last[1] + last[3]);
            let cur_mid = 0.5 * (r[1] + r[3]);
            let line_h = (last[3] - last[1]).max(r[3] - r[1]).max(6.0);
            let same_line = (cur_mid - last_mid).abs() <= 0.55 * line_h
                && r[0] >= last[0] - 4.0
                && r[0] - last[2] <= 3.0 * line_h;
            if same_line {
                last[0] = round2(last[0].min(r[0]));
                last[1] = round2(last[1].min(r[1]));
                last[2] = round2(last[2].max(r[2]));
                last[3] = round2(last[3].max(r[3]));
                continue;
            }
        }
        merged.push(r);
    }
    merged
}

/// Locates `query_text` in `map` and returns Zotero-compatible `annotationPosition`, page label,
/// and sort index.
pub fn find_text_position(
    map: &PdfMap,
    query_text: &str,
    page_hint: Option<usize>,
) -> Option<LocatedPosition> {
    let query = tokenize(query_text);
    if query.is_empty() || map.pages.is_empty() {
        return None;
    }

    // Order pages so `page_hint` (if provided) is searched first.
    let mut order: Vec<usize> = (0..map.pages.len()).collect();
    if let Some(hint) = page_hint {
        order.sort_by_key(|&i| (i as isize - hint as isize).unsigned_abs());
    }

    // Pass 1: exact contiguous token match within a single page.
    for &pi in &order {
        let page = &map.pages[pi];
        let tokens = flatten_page_tokens(page);
        if tokens.len() < query.len() {
            continue;
        }
        for start in 0..=tokens.len() - query.len() {
            if tokens[start..start + query.len()]
                .iter()
                .zip(&query)
                .all(|(t, q)| t.norm == *q)
            {
                return Some(build_location(page, &tokens[start..start + query.len()]));
            }
        }
    }

    // Pass 1b: the text runs over a page break. Match its head at the end of one page's body text
    // and its tail at the start of the next page's, skipping whatever sits between them (footnotes,
    // page numbers, running headers), and keep the two parts as one highlight with `nextPageRects`
    // instead of stretching the first page's part over that material.
    if let Some(loc) = find_across_page_break(map, &query, &order) {
        return Some(loc);
    }

    // Pass 1c: letter by letter, for PDFs whose words came out broken apart or glued together, and
    // for quotes with inline math.
    if let Some(loc) = find_by_characters(map, query_text, page_hint) {
        return Some(loc);
    }

    // Pass 2: fuzzy window match (handles inline math symbols or minor ligature differences).
    let mut best: Option<(f64, usize, usize, usize)> = None;
    let min_ratio = if query.len() <= 3 { 0.66 } else { 0.72 };
    for &pi in &order {
        let page = &map.pages[pi];
        let tokens = flatten_page_tokens(page);
        if tokens.is_empty() {
            continue;
        }
        let win = query.len().min(tokens.len());
        for start in 0..=tokens.len().saturating_sub(win) {
            if tokens[start].norm != query[0] {
                continue;
            }
            let end = (start + (query.len() * 5 / 4).max(query.len() + 2)).min(tokens.len());
            let mut qi = 0usize;
            let mut last_hit = start;
            for (offset, tok) in tokens[start..end].iter().enumerate() {
                if qi < query.len() && tok.norm == query[qi] {
                    qi += 1;
                    last_hit = start + offset;
                }
            }
            let ratio = qi as f64 / query.len() as f64;
            if ratio >= min_ratio && best.is_none_or(|(b, _, _, _)| ratio > b) {
                best = Some((ratio, pi, start, last_hit + 1));
            }
        }
    }

    if let Some((_, pi, start, end)) = best {
        let page = &map.pages[pi];
        let tokens = flatten_page_tokens(page);
        if start < end && end <= tokens.len() {
            return Some(build_location(page, &tokens[start..end]));
        }
    }

    // Pass 3: if query spans a page break, match its prefix (first 6 words) to anchor on the starting page.
    if query.len() >= 6 {
        let prefix = &query[..6];
        for &pi in &order {
            let page = &map.pages[pi];
            let tokens = flatten_page_tokens(page);
            if tokens.len() < prefix.len() {
                continue;
            }
            for start in 0..=tokens.len() - prefix.len() {
                if tokens[start..start + prefix.len()]
                    .iter()
                    .zip(prefix)
                    .all(|(t, q)| t.norm == *q)
                {
                    // Only as far as the text keeps matching: past that point the page holds
                    // footnotes, the page number or other material that is not part of the quote.
                    let mut end = start + prefix.len();
                    while end < tokens.len()
                        && end - start < query.len()
                        && tokens[end].norm == query[end - start]
                    {
                        end += 1;
                    }
                    return Some(build_location(page, &tokens[start..end]));
                }
            }
        }
    }

    None
}

fn find_by_characters(map: &PdfMap, query_text: &str, page_hint: Option<usize>) -> Option<LocatedPosition> {
    let text = crate::pdfalign::PdfText::new(map);
    let expect = page_hint.and_then(|p| text.page_offset(p));
    let found = text
        .find(&crate::pdfalign::squash(query_text), expect)
        .filter(|f| f.coverage >= 0.8)?;
    let mut spans = text.rects(&found).into_iter();
    let first = spans.next()?;
    let next = spans.next().filter(|n| n.page_index == first.page_index + 1);
    let page = map.pages.iter().find(|p| p.page_index == first.page_index)?;
    Some(LocatedPosition {
        sort_index: sort_index(page, text.char_offset(&found), &first.rects),
        page_label: (first.page_index + 1).to_string(),
        position: AnnotationPosition {
            page_index: first.page_index,
            rects: Some(first.rects),
            paths: None,
            width: None,
            next_page_rects: next.map(|n| n.rects),
            font_size: None,
            rotation: None,
        },
    })
}

/// Zotero sort key `page|character offset|distance from the page top`, the order of its sidebar.
fn sort_index(page: &PageMap, char_offset: usize, rects: &[[f64; 4]]) -> String {
    let top = rects.first().map_or(0.0, |r| (page.height - r[3]).max(0.0));
    format!(
        "{:05}|{:06}|{:05}",
        page.page_index,
        char_offset.min(999_999),
        safe_clamp(top.floor(), 0.0, 99_999.0) as u32
    )
}

/// Sort key for a position the user marked in the PDF itself.
pub fn sort_index_at(map: Option<&PdfMap>, pos: &AnnotationPosition) -> String {
    let rects = pos.rects.as_deref().unwrap_or_default();
    let page = map.and_then(|m| m.pages.iter().find(|p| p.page_index == pos.page_index));
    let (Some(page), Some(first)) = (page, rects.first()) else {
        return format!("{:05}|000000|00000", pos.page_index);
    };
    let (x, y) = (first[0] + 1.0, 0.5 * (first[1] + first[3]));
    let mut offset = 0usize;
    let mut best = (f64::INFINITY, 0usize);
    for w in &page.words {
        let d = dist_sq_to_box(x, y, w.r);
        if d < best.0 {
            best = (d, offset);
        }
        offset += w.t.len() + 1;
    }
    sort_index(page, best.1, rects)
}

/// Whether this is the made-up spot (top left of the first page) that marks were given when their
/// text wasn't found, before such marks were held back.
pub fn is_placeholder(pos: &AnnotationPosition) -> bool {
    pos.page_index == 0
        && pos.next_page_rects.is_none()
        && matches!(pos.rects.as_deref(), Some([r]) if r[0] == 72.0 && r[1] == 700.0 && matches!(r[2], 88.0 | 200.0))
}

/// Most tokens allowed between the end of a quote's head on one page and the end of that page's
/// text (footnotes, page number), and before its tail on the next page (running header).
const PAGE_BREAK_GAP_TOKENS: usize = 60;

/// Finds `query` split over a page break: a head that runs to (near) the end of page `p` and a
/// tail at (near) the start of page `p + 1`. Handles a word hyphenated across the break.
fn find_across_page_break(map: &PdfMap, query: &[String], order: &[usize]) -> Option<LocatedPosition> {
    if query.len() < 2 {
        return None;
    }
    let min_head = if query.len() >= 6 { 3 } else { 1 };
    for &pi in order {
        let Some(next) = map.pages.get(pi + 1) else { continue };
        let page = &map.pages[pi];
        let a = flatten_page_tokens(page);
        let b = flatten_page_tokens(next);
        if a.is_empty() || b.is_empty() {
            continue;
        }
        let a_from = a.len().saturating_sub(PAGE_BREAK_GAP_TOKENS + query.len());
        for start in a_from..a.len() {
            if a[start].norm != query[0] {
                continue;
            }
            let mut i = start;
            let mut q = 0usize;
            while i < a.len() && q < query.len() && a[i].norm == query[q] {
                i += 1;
                q += 1;
            }
            // A word split by a hyphen over the break: "multi-" here, "plicative" over there.
            let mut split_rest: Option<&str> = None;
            if q < query.len() && i < a.len() {
                let w = a[i].word_indices.last().and_then(|&wi| page.words.get(wi));
                if w.is_some_and(|w| w.t.ends_with('-'))
                    && query[q].len() > a[i].norm.len()
                    && query[q].starts_with(a[i].norm.as_str())
                {
                    split_rest = Some(&query[q][a[i].norm.len()..]);
                    i += 1;
                }
            }
            if q >= query.len() || q < min_head || a.len() - i > PAGE_BREAK_GAP_TOKENS {
                continue;
            }
            let head_end = i;
            let rest: Vec<&str> = split_rest
                .into_iter()
                .chain(query[q + usize::from(split_rest.is_some())..].iter().map(|s| s.as_str()))
                .collect();
            if rest.is_empty() {
                continue;
            }
            let b_to = b.len().min(PAGE_BREAK_GAP_TOKENS + 1);
            for j in 0..b_to {
                if j + rest.len() > b.len() {
                    break;
                }
                if b[j..j + rest.len()].iter().zip(&rest).all(|(t, r)| t.norm == *r) {
                    let mut loc = build_location(page, &a[start..head_end]);
                    let next_rects = matched_rects(next, &b[j..j + rest.len()]);
                    if !next_rects.is_empty() {
                        loc.position.next_page_rects = Some(next_rects);
                    }
                    return Some(loc);
                }
            }
        }
    }
    None
}

fn matched_rects(page: &PageMap, matched: &[FlatToken]) -> Vec<[f64; 4]> {
    let mut raw_rects = Vec::new();
    let mut last_wi = None;
    for tok in matched {
        for &wi in &tok.word_indices {
            if last_wi != Some(wi) {
                if let Some(w) = page.words.get(wi) {
                    raw_rects.push(w.r);
                    last_wi = Some(wi);
                }
            }
        }
    }
    merge_line_rects(&raw_rects)
}

fn build_location(page: &PageMap, matched: &[FlatToken]) -> LocatedPosition {
    let rects = matched_rects(page, matched);
    let char_offset = matched.first().map_or(0, |t| t.char_offset);
    let sort_index = sort_index(page, char_offset, &rects);
    LocatedPosition {
        position: AnnotationPosition {
            page_index: page.page_index,
            rects: Some(rects),
            paths: None,
            width: None,
            next_page_rects: None,
            font_size: None,
            rotation: None,
        },
        page_label: (page.page_index + 1).to_string(),
        sort_index,
    }
}

impl PdfMap {
    /// Whether every word is in the same place as in `other`: two copies of one PDF.
    pub fn same_layout(&self, other: &Self) -> bool {
        self.pages.len() == other.pages.len()
            && self.pages.iter().zip(&other.pages).all(|(a, b)| {
                a.words.len() == b.words.len()
                    && a.words.iter().zip(&b.words).all(|(v, w)| v.t == w.t && v.r.iter().zip(&w.r).all(|(p, q)| (p - q).abs() <= 1.0))
            })
    }
}

/// Whether these rectangles lie on `text`, however its words are broken at line ends.
pub fn has_text_at(map: &PdfMap, pos: &AnnotationPosition, text: &str) -> bool {
    let on = |page: usize, rects: &[[f64; 4]]| -> String {
        let words = map.pages.iter().find(|p| p.page_index == page).map_or(&[][..], |p| &p.words);
        let covered = |w: &&WordBox| {
            let (x, y) = (0.5 * (w.r[0] + w.r[2]), 0.5 * (w.r[1] + w.r[3]));
            rects.iter().any(|r| x >= r[0] - 1.0 && x <= r[2] + 1.0 && y >= r[1] - 1.0 && y <= r[3] + 1.0)
        };
        words.iter().filter(covered).map(|w| w.t.as_str()).collect()
    };
    let there = on(pos.page_index, pos.rects.as_deref().unwrap_or_default())
        + &on(pos.page_index + 1, pos.next_page_rects.as_deref().unwrap_or_default());
    let (there, wanted) = (tokenize(&there).concat(), tokenize(text).concat());
    !there.is_empty() && (there == wanted || wanted.len() > 3 && there.contains(&wanted) || there.len() > 3 && wanted.contains(&there) && there.len() * 10 >= wanted.len() * 7)
}

/// Returns a short text snippet from the PDF near a Zotero annotation position (used to anchor
/// `note`, `text`, `image`, and `ink` annotations that have no `annotationText`).
pub fn context_at_position(map: &PdfMap, pos: &AnnotationPosition) -> Option<String> {
    let page = map.pages.get(pos.page_index)?;
    if page.words.is_empty() {
        return None;
    }
    // Find target bounding box from rects or ink paths.
    let target = if let Some(rects) = pos.rects.as_ref().filter(|r| !r.is_empty()) {
        let mut b = rects[0];
        for r in &rects[1..] {
            b[0] = b[0].min(r[0]);
            b[1] = b[1].min(r[1]);
            b[2] = b[2].max(r[2]);
            b[3] = b[3].max(r[3]);
        }
        b
    } else {
        let paths = pos.paths.as_ref().filter(|p| !p.is_empty())?;
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for stroke in paths {
            for pair in stroke.chunks_exact(2) {
                min_x = min_x.min(pair[0]);
                max_x = max_x.max(pair[0]);
                min_y = min_y.min(pair[1]);
                max_y = max_y.max(pair[1]);
            }
        }
        if !min_x.is_finite() {
            return None;
        }
        [min_x, min_y, max_x, max_y]
    };

    let cx = 0.5 * (target[0] + target[2]);
    let cy = 0.5 * (target[1] + target[3]);

    // Find the word closest to the target box center.
    let nearest = page
        .words
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| {
            let da = dist_sq_to_box(cx, cy, a.r);
            let db = dist_sq_to_box(cx, cy, b.r);
            da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
        })?
        .0;

    let start = nearest.saturating_sub(4);
    let end = (nearest + 10).min(page.words.len());
    let snippet = page.words[start..end]
        .iter()
        .map(|w| w.t.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    (!snippet.trim().is_empty()).then_some(snippet)
}

fn dist_sq_to_box(x: f64, y: f64, r: [f64; 4]) -> f64 {
    let dx = if x < r[0] {
        r[0] - x
    } else if x > r[2] {
        x - r[2]
    } else {
        0.0
    };
    let dy = if y < r[1] {
        r[1] - y
    } else if y > r[3] {
        y - r[3]
    } else {
        0.0
    };
    dx * dx + dy * dy
}

/// Builds a fallback sticky-note position at the top-left of a matched passage or page 0.
pub fn note_position_for_text(
    map: Option<&PdfMap>,
    anchor_text: &str,
    page_hint: Option<usize>,
) -> LocatedPosition {
    if let Some(m) = map {
        if let Some(loc) = find_text_position(m, anchor_text, page_hint) {
            if let Some(first) = loc.position.rects.as_ref().and_then(|r| r.first()) {
                let note_rect = [
                    round2(first[0]),
                    round2(first[1]),
                    round2(first[0] + 16.0),
                    round2(first[3]),
                ];
                return LocatedPosition {
                    position: AnnotationPosition {
                        page_index: loc.position.page_index,
                        rects: Some(vec![note_rect]),
                        paths: None,
                        width: None,
                        next_page_rects: None,
                        font_size: None,
                        rotation: None,
                    },
                    page_label: loc.page_label,
                    sort_index: loc.sort_index,
                };
            }
        }
    }
    let page_index = page_hint.unwrap_or(0);
    LocatedPosition {
        position: AnnotationPosition {
            page_index,
            rects: Some(vec![[72.0, 700.0, 88.0, 716.0]]),
            paths: None,
            width: None,
            next_page_rects: None,
            font_size: None,
            rotation: None,
        },
        page_label: (page_index + 1).to_string(),
        sort_index: format!("{page_index:05}|000000|00000"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_map() -> PdfMap {
        PdfMap {
            version: VERSION,
            pages: vec![PageMap {
                page_index: 0,
                width: 612.0,
                height: 792.0,
                words: vec![
                    WordBox {
                        t: "Attention".into(),
                        r: [72.0, 680.0, 120.0, 692.0],
                    },
                    WordBox {
                        t: "is".into(),
                        r: [124.0, 680.0, 134.0, 692.0],
                    },
                    WordBox {
                        t: "all".into(),
                        r: [138.0, 680.0, 152.0, 692.0],
                    },
                    WordBox {
                        t: "you".into(),
                        r: [72.0, 664.0, 92.0, 676.0],
                    },
                    WordBox {
                        t: "need.".into(),
                        r: [96.0, 664.0, 124.0, 676.0],
                    },
                ],
            }],
        }
    }

    #[test]
    fn locates_multiline_text_and_merges_line_rects() {
        let map = sample_map();
        let loc = find_text_position(&map, "Attention is all you need", None).unwrap();
        assert_eq!(loc.position.page_index, 0);
        assert_eq!(loc.page_label, "1");
        let rects = loc.position.rects.unwrap();
        assert_eq!(rects.len(), 2);
        assert_eq!(rects[0], [72.0, 680.0, 152.0, 692.0]);
        assert_eq!(rects[1], [72.0, 664.0, 124.0, 676.0]);
    }

    #[test]
    fn finds_context_near_note_or_ink_position() {
        let map = sample_map();
        let pos = AnnotationPosition {
            page_index: 0,
            rects: Some(vec![[100.0, 666.0, 116.0, 676.0]]),
            paths: None,
            width: None,
            next_page_rects: None,
            font_size: None,
            rotation: None,
        };
        let ctx = context_at_position(&map, &pos).unwrap();
        assert!(ctx.contains("you"));
        assert!(ctx.contains("need."));
    }

    #[test]
    fn handles_edge_and_out_of_bounds_glyphs_without_panicking() {
        let page = layout::Page {
            width: 612.0,
            height: 792.0,
            glyphs: vec![
                layout::Glyph {
                    x: 612.0,
                    y: 100.0,
                    end: 615.0,
                    size: 10.0,
                    text: "edge".into(),
                    accent: None,
                    seq: 0,
                    space_after: true,
                    style: 0,
                    form: 0,
                },
                layout::Glyph {
                    x: -10.0,
                    y: -5.0,
                    end: -2.0,
                    size: 10.0,
                    text: "top".into(),
                    accent: None,
                    seq: 1,
                    space_after: true,
                    style: 0,
                    form: 0,
                },
                layout::Glyph {
                    x: f64::NAN,
                    y: 50.0,
                    end: 60.0,
                    size: 10.0,
                    text: "nan".into(),
                    accent: None,
                    seq: 2,
                    space_after: false,
                    style: 0,
                    form: 0,
                },
            ],
            graphics: Vec::new(),
        };
        let map = from_pages(&[page]);
        assert_eq!(map.pages.len(), 1);
        assert_eq!(map.pages[0].words.len(), 2);
        assert_eq!(map.pages[0].words[0].r[0], 612.0);
        assert_eq!(map.pages[0].words[0].r[2], 612.0);
    }

    /// Lays words out left to right on one line at `y` (PDF bottom-left), 6pt per character.
    fn line(words: &[&str], x0: f64, y: f64) -> Vec<WordBox> {
        let mut x = x0;
        words
            .iter()
            .map(|w| {
                let wd = 6.0 * w.chars().count() as f64;
                let b = WordBox { t: (*w).into(), r: [x, y, x + wd, y + 11.0] };
                x += wd + 4.0;
                b
            })
            .collect()
    }

    fn page(page_index: usize, lines: Vec<Vec<WordBox>>) -> PageMap {
        PageMap { page_index, width: 612.0, height: 792.0, words: lines.into_iter().flatten().collect() }
    }

    /// Page 0 ends with a sentence's start, then a footnote and the page number; page 1 opens with
    /// a running header, then the rest of the sentence.
    fn two_page_map(tail_word: &str, head_word: &str) -> PdfMap {
        PdfMap {
            version: VERSION,
            pages: vec![
                page(0, vec![
                    line(&["Earlier", "methods", "need", "many", "views."], 72.0, 120.0),
                    line(&["In", "this", "work", "we", "propose", "a", tail_word], 72.0, 104.0),
                    line(&["1", "Work", "done", "during", "an", "internship."], 72.0, 60.0),
                    line(&["3"], 300.0, 30.0),
                ]),
                page(1, vec![
                    line(&["Preprint.", "Under", "review."], 72.0, 760.0),
                    line(&[head_word, "for", "monocular", "depth", "estimation."], 72.0, 700.0),
                    line(&["It", "runs", "in", "real", "time."], 72.0, 684.0),
                ]),
            ],
        }
    }

    fn overlaps(a: [f64; 4], b: [f64; 4]) -> bool {
        a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
    }

    #[test]
    fn splits_a_highlight_over_a_page_break_without_the_footer_or_header() {
        let map = two_page_map("novel", "method");
        let loc = find_text_position(
            &map,
            "we propose a novel method for monocular depth estimation.",
            Some(0),
        )
        .unwrap();
        let pos = &loc.position;
        assert_eq!(pos.page_index, 0);
        let rects = pos.rects.as_ref().unwrap();
        let next = pos.next_page_rects.as_ref().expect("part on the next page");
        // First page: only the "we propose a novel" line, not the footnote or page number.
        assert_eq!(rects.len(), 1);
        assert!(rects[0][1] >= 100.0, "{rects:?}");
        for w in &map.pages[0].words[12..] {
            assert!(!rects.iter().any(|r| overlaps(*r, w.r)), "covers {}", w.t);
        }
        // Next page: only the "method ... estimation." line, not the running header.
        assert_eq!(next.len(), 1);
        assert!(next[0][1] >= 690.0 && next[0][3] < 750.0, "{next:?}");
        let json = serde_json::to_string(pos).unwrap();
        assert!(json.contains("\"nextPageRects\""), "{json}");
    }

    #[test]
    fn joins_a_word_hyphenated_over_a_page_break() {
        let map = two_page_map("nov-", "el");
        let loc = find_text_position(&map, "we propose a novel for monocular depth", Some(0)).unwrap();
        assert_eq!(loc.position.page_index, 0);
        let next = loc.position.next_page_rects.as_ref().unwrap();
        assert!(next[0][1] >= 690.0, "{next:?}");
    }

    #[test]
    fn text_on_one_page_has_no_next_page_part() {
        let map = two_page_map("novel", "method");
        let loc = find_text_position(&map, "for monocular depth estimation", None).unwrap();
        assert_eq!(loc.position.page_index, 1);
        assert!(loc.position.next_page_rects.is_none());
        assert!(!serde_json::to_string(&loc.position).unwrap().contains("nextPageRects"));
    }
}
