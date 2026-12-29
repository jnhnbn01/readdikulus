//! Turns the characters and drawings of a PDF's pages into a paper: headings, paragraphs in
//! reading order, figures and tables with their captions, equations, lists, footnotes.
//!
//! Each page is taken apart before any text is joined. Captions are found first, and with them the
//! picture or the ruled table they belong to; that region leaves the page as one block. What is
//! left is prose, which is read column by column and joined into paragraphs that run on over
//! figures, footnotes, columns and pages.

use crate::layout::{
    Glyph, Graphic, GraphicKind, Line, Page, Region, Style, code_len, drop_line_numbers, equation_number,
    gutter, header_footer_key, is_line_number, is_math, line_tex, lines, median_pitch, plain_text, render, style,
    table_rows, words,
};
use crate::model::{Block, Builder};
use crate::pdfread::OutlineEntry;
use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

/// A rectangle of a page, `y` down from the top, in PDF points.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

impl Area {
    const NONE: Area = Area { x0: f64::MAX, y0: f64::MAX, x1: f64::MIN, y1: f64::MIN };
    fn add(&mut self, o: Area) {
        self.x0 = self.x0.min(o.x0);
        self.y0 = self.y0.min(o.y0);
        self.x1 = self.x1.max(o.x1);
        self.y1 = self.y1.max(o.y1);
    }
    fn is_empty(&self) -> bool {
        self.x1 <= self.x0 || self.y1 < self.y0
    }
    fn width(&self) -> f64 {
        self.x1 - self.x0
    }
    fn height(&self) -> f64 {
        self.y1 - self.y0
    }
    fn mid(&self) -> (f64, f64) {
        ((self.x0 + self.x1) / 2., (self.y0 + self.y1) / 2.)
    }
    fn holds(&self, (x, y): (f64, f64), slack: f64) -> bool {
        x >= self.x0 - slack && x <= self.x1 + slack && y >= self.y0 - slack && y <= self.y1 + slack
    }
    /// How much of the smaller of two areas the other covers.
    fn overlap(&self, o: &Area) -> f64 {
        let w = (self.x1.min(o.x1) - self.x0.max(o.x0)).max(0.);
        let h = (self.y1.min(o.y1) - self.y0.max(o.y0)).max(0.);
        w * h / (self.width() * self.height()).min(o.width() * o.height()).max(1.)
    }
    fn near(&self, o: &Area, gap: f64) -> bool {
        self.x0 - gap <= o.x1 && o.x0 - gap <= self.x1 && self.y0 - gap <= o.y1 && o.y0 - gap <= self.y1
    }
}

fn area(g: &Graphic) -> Area {
    Area { x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 }
}

/// A part of a page to show as a picture.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Crop {
    pub page: usize,
    pub area: Area,
}

#[derive(Debug, PartialEq)]
pub enum Item {
    /// The paper's title: the largest text on the first page.
    Title(String),
    /// Authors, affiliations and whatever else stands before the abstract.
    Front(Vec<String>),
    Heading(u8, Vec<String>),
    /// The lines of a paragraph.
    Para(Vec<String>),
    /// A footnote.
    Note(Vec<String>),
    Block(Block),
    Figure { crop: Crop, caption: Vec<String> },
    Table { rows: Vec<Vec<String>>, crop: Crop, caption: Vec<String> },
    /// A display equation; `crop` when it is too tall for one line of TeX.
    Equation { tex: String, crop: Option<Crop> },
}

/// A piece of a line that belongs to one column.
#[derive(Clone, Debug)]
struct Seg {
    line: Line,
    region: Region,
    area: Area,
    text: String,
    /// The float of this page that stands here.
    float: Option<usize>,
}

impl Seg {
    fn new(line: Line, region: Region) -> Seg {
        let area = Area { x0: line.x0(), y0: line.y - 0.75 * line.size, x1: line.x1(), y1: line.y + 0.25 * line.size };
        Seg { text: plain_text(&line), area, line, region, float: None }
    }
    fn words(&self) -> usize {
        self.text.split_whitespace().count()
    }
    fn share(&self, bit: u8) -> f64 {
        let n = self.line.glyphs.iter().filter(|g| g.style & bit != 0).count();
        n as f64 / self.line.glyphs.len().max(1) as f64
    }
    /// Words of ordinary language: lowercase, three letters or more, not set in a math font.
    fn prose_words(&self) -> usize {
        words(&self.line.glyphs, self.line.size)
            .iter()
            .filter(|w| w.iter().all(|g| g.style & style::MATH == 0))
            .filter(|w| is_word(&w.iter().map(|g| g.text.as_str()).collect::<String>()))
            .count()
    }
}

fn is_word(w: &str) -> bool {
    let w = w.trim_matches(|c: char| !c.is_alphabetic());
    w.chars().count() >= 3 && w.chars().all(|c| c.is_alphabetic() || c == '-') && w.chars().skip(1).all(|c| !c.is_uppercase())
}

static CAPTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?i)((?:supplementary |extended data |supp\. )?(?:figure|fig\.|fig|table|tab\.|algorithm|listing|scheme|chart|plate))\s*((?:[a-z]\.?)?\d+(?:[.\-]\d+)*[a-z]?|[ivx]+)\b\s*([.:|—–-]?)",
    )
    .unwrap()
});
static BULLET: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:[•‣▪◦●■–∙·▶►✓⋄]|\(?(?:\d{1,2}|[a-z]|[ivx]{1,4})\)|\d{1,2}\.)\s+\S").unwrap());
static NUMBERED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^((?:\d{1,2}|[A-Z])(?:\.\d{1,2}){0,3}|[IVX]{1,5})(\.?)\s+(\S.*)$").unwrap()
});
static TOC_LINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?:\.\s?){4,}\s*[\divxl]*$").unwrap());
static COPYRIGHT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:©|\(c\) \d{4}|Copyright\b|arXiv:\d{4}|Permission to make digital)").unwrap());
static REFERENCE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:\[[^\]]{1,24}\]|\(?\d{1,3}[.)])\s*\S").unwrap());

const NAMED: &[&str] = &[
    "abstract", "summary", "introduction", "background", "related work", "related works", "method", "methods",
    "methodology", "approach", "experiments", "experimental setup", "evaluation", "results", "discussion",
    "limitations", "conclusion", "conclusions", "conclusion and future work", "acknowledgments",
    "acknowledgements", "acknowledgment", "acknowledgement", "references", "bibliography", "appendix",
    "supplementary material", "ethics statement", "reproducibility statement", "impact statement",
    "broader impact", "author contributions", "data availability", "code availability", "preliminaries",
];

fn squash(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

fn is_named(s: &str) -> bool {
    NAMED.contains(&s.trim().trim_end_matches([':', '.', '—', '-']).to_lowercase().as_str())
}

/// Everything known about the paper's typography before reading it.
struct Look {
    /// Size of the running text.
    body: f64,
    bold_body: bool,
    /// Where the gap between the columns is, for a two-column paper.
    gutter: Option<f64>,
    /// Section titles from the PDF's bookmarks and their levels.
    outline: HashMap<String, u8>,
}

/// The page before its text is read: lines, drawings, size.
struct Sheet {
    width: f64,
    height: f64,
    lines: Vec<Line>,
    graphics: Vec<Graphic>,
}

/// Reads every page into items.
pub fn items(pages: Vec<Page>, outline: &[OutlineEntry], b: &mut Builder) -> Vec<Item> {
    let (laid, look, tables_below) = lay_out(pages, outline);
    let mut reader = Reader { look, tables_below, b, out: Vec::new(), para: Vec::new(), pending: Vec::new(), prev: None, refs: false, refs_hang: false, toc: false };
    for (no, s) in laid.into_iter().enumerate() {
        reader.page(no, s);
    }
    reader.flush();
    front_matter(reader.out)
}

/// Every page's lines in their columns, how the paper is set, and on which side of a caption its tables stand.
fn lay_out(pages: Vec<Page>, outline: &[OutlineEntry]) -> (Vec<Laid>, Look, Option<bool>) {
    let mut sheets: Vec<Sheet> = pages.into_iter().map(sheet).collect();
    drop_running_heads(&mut sheets);
    drop_running_graphics(&mut sheets);
    let look = look(&sheets, outline);
    let laid: Vec<Laid> = sheets.into_iter().map(|s| lay(s, &look)).collect();
    let below = tables_below(&laid, &look);
    (laid, look, below)
}

/// `('f', "3")` for "Figure 3" and "Fig. 3": what a caption is about, however it is written.
pub fn float_name(caption: &str) -> Option<(char, String)> {
    let m = CAPTION.captures(caption.trim_start_matches(|c: char| c == '*' || c.is_whitespace()))?;
    let kind = m[1].to_lowercase();
    let kind = if kind.contains("fig") { 'f' } else if kind.contains("tab") { 't' } else { kind.chars().next()? };
    Some((kind, m[2].replace('.', "").to_uppercase()))
}

/// Goes up when [`areas`] come out differently.
pub const AREAS: u32 = 1;

/// Where the figures and tables of a page are, and the text around them, for the PDF view. Boxes are
/// `[left, bottom, right, top]`, as in the PDF.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PageAreas {
    pub page_index: usize,
    pub floats: Vec<FloatArea>,
    /// Lines of running text, headings and captions: no figure reaches over one.
    pub text: Vec<[f64; 4]>,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct FloatArea {
    /// The first line of its caption.
    pub caption: String,
    pub rect: [f64; 4],
}

/// The figures and tables of every page that has any.
pub fn areas(pages: Vec<Page>, outline: &[OutlineEntry]) -> Vec<PageAreas> {
    let heights: Vec<f64> = pages.iter().map(|p| if p.height.is_finite() && p.height > 0. { p.height } else { 792. }).collect();
    let (laid, look, below) = lay_out(pages, outline);
    let mut out = Vec::new();
    for (page_index, (p, height)) in laid.iter().zip(heights).enumerate() {
        let rect = |a: &Area| [a.x0, height - a.y1, a.x1, height - a.y0].map(|v| (v * 10.).round() / 10.);
        let mut finder = Floats::new(&look, &p.segs, &p.graphics, p.text, p.gx, below);
        let found = finder.find();
        if found.iter().all(|f| f.caption.is_empty()) {
            continue;
        }
        let captions: HashSet<usize> = found.iter().flat_map(|f| f.caption.iter().copied()).collect();
        let text = (0..p.segs.len())
            .filter(|i| captions.contains(i) || !finder.used[*i] && (finder.is_prose(*i, p.text.width()) || finder.is_heading(&p.segs[*i])))
            .map(|i| rect(&p.segs[i].area))
            .collect();
        let floats = found
            .iter()
            .filter(|f| !f.area.is_empty())
            .filter_map(|f| Some(FloatArea { caption: p.segs[*f.caption.first()?].text.clone(), rect: rect(&f.area) }))
            .collect();
        out.push(PageAreas { page_index, floats, text });
    }
    out
}

/// A page with its lines given to their columns.
struct Laid {
    segs: Vec<Seg>,
    graphics: Vec<Graphic>,
    /// What its text fills.
    text: Area,
    gx: Option<f64>,
}

fn lay(sheet: Sheet, look: &Look) -> Laid {
    let Sheet { width, lines: ls, graphics, .. } = sheet;
    let gx = if ls.len() < 8 { look.gutter } else { gutter(&ls, width).or(look.gutter) };
    let segs = split_beside(columns(ls, gx));
    let mut text = Area::NONE;
    for s in segs.iter().filter(|s| s.words() >= 5) {
        text.add(s.area);
    }
    if text.is_empty() {
        text = Area { x0: 0.06 * width, y0: 0., x1: 0.94 * width, y1: 0. };
    }
    Laid { segs, graphics, text, gx }
}

/// A paper sets the captions of its tables all above or all below them. `None` when that can't be told.
fn tables_below(pages: &[Laid], look: &Look) -> Option<bool> {
    let (below, above) = pages
        .iter()
        .map(|p| Floats::new(look, &p.segs, &p.graphics, p.text, p.gx, None).table_sides())
        .fold((0, 0), |n, m| (n.0 + m.0, n.1 + m.1));
    (below.max(above) >= 2 && below.max(above) >= 3 * below.min(above)).then_some(below > above)
}

fn sheet(page: Page) -> Sheet {
    let width = if page.width > 0. { page.width } else { page.glyphs.iter().map(|g| g.end).fold(0., f64::max) + 20. };
    let height = if page.height > 0. { page.height } else { f64::MAX };
    // The text of a placed drawing is part of its picture.
    let mut ls = lines(page.glyphs.into_iter().filter(|g| g.form == 0).collect());
    drop_line_numbers(&mut ls);
    ls.retain(|l| {
        let edge = l.y < 0.08 * height || l.y > 0.92 * height;
        !(edge && is_line_number(plain_text(l).trim()))
    });
    Sheet { width, height, lines: ls, graphics: page.graphics }
}

/// Drops pictures at the same place on several pages: a journal's logo, a banner.
fn drop_running_graphics(sheets: &mut [Sheet]) {
    let key = |g: &Graphic| [g.x0, g.y0, g.x1, g.y1].map(|v| (v / 2.).round() as i64);
    let mut seen: HashMap<[i64; 4], usize> = HashMap::new();
    for s in sheets.iter() {
        let mut keys: Vec<_> = s.graphics.iter().map(key).collect();
        keys.sort_unstable();
        keys.dedup();
        keys.into_iter().for_each(|k| *seen.entry(k).or_default() += 1);
    }
    let many = 3.max(sheets.len() / 4);
    for s in sheets {
        let height = s.height;
        s.graphics.retain(|g| seen[&key(g)] < many || g.y1 > 0.12 * height && g.y0 < 0.92 * height);
    }
}

/// Drops headers and footers: the outermost lines of a page that come back on other pages.
fn drop_running_heads(sheets: &mut [Sheet]) {
    let outer = |s: &Sheet, i: usize| {
        let y = s.lines[i].y;
        let above = s.lines.iter().filter(|l| l.y < y - 2.).count();
        let below = s.lines.iter().filter(|l| l.y > y + 2.).count();
        (above.min(below) < 2, y < 0.09 * s.height || y > 0.91 * s.height)
    };
    let key = |l: &Line| Some(header_footer_key(&plain_text(l))).filter(|k| k.chars().count() <= 120);
    let mut count: HashMap<String, usize> = HashMap::new();
    for s in sheets.iter() {
        let keys: HashSet<String> = (0..s.lines.len())
            .filter(|i| outer(s, *i) != (false, false))
            .filter_map(|i| key(&s.lines[i]))
            .collect();
        for k in keys {
            *count.entry(k).or_default() += 1;
        }
    }
    let pages = sheets.len();
    for s in sheets {
        let drop: Vec<bool> = (0..s.lines.len())
            .map(|i| {
                let (outermost, edge) = outer(s, i);
                let Some(k) = key(&s.lines[i]).filter(|_| outermost || edge) else { return false };
                // A bare page number leaves nothing of the line.
                let number = k.is_empty() && plain_text(&s.lines[i]).trim().len() <= 4;
                let n = count.get(&k).copied().unwrap_or(0);
                pages >= 2 && (number || k.chars().count() >= 4 && n >= if edge { 2 } else { 3 })
            })
            .collect();
        let mut drop = drop.into_iter();
        s.lines.retain(|_| !drop.next().unwrap());
    }
}

fn look(sheets: &[Sheet], outline: &[OutlineEntry]) -> Look {
    let mut sizes: HashMap<i64, (usize, usize)> = HashMap::new();
    for l in sheets.iter().flat_map(|s| &s.lines) {
        let e = sizes.entry((l.size * 4.).round() as i64).or_default();
        e.0 += l.glyphs.len();
        e.1 += l.glyphs.iter().filter(|g| g.style & style::BOLD != 0).count();
    }
    let (k, (n, bold)) = sizes.into_iter().max_by_key(|(_, (n, _))| *n).unwrap_or((40, (1, 0)));
    let mut gutters: Vec<f64> = sheets.iter().filter_map(|s| gutter(&s.lines, s.width)).collect();
    gutters.sort_by(f64::total_cmp);
    let gutter = (gutters.len() * 5 >= sheets.len() * 2).then(|| gutters.get(gutters.len() / 2).copied()).flatten();
    let outline = if outline.len() >= 3 {
        outline.iter().map(|e| (squash(&e.title), (e.level + 1).min(4))).collect()
    } else {
        HashMap::new()
    };
    Look { body: k as f64 / 4., bold_body: bold * 2 > n, gutter, outline }
}

/// What stands before the abstract or the first section is shown but isn't part of the text.
fn front_matter(items: Vec<Item>) -> Vec<Item> {
    let long = |l: &[String]| l.iter().map(|s| s.chars().count()).sum::<usize>() >= 420;
    let start = items
        .iter()
        .position(|i| match i {
            // Author names in bold look like headings too.
            Item::Heading(_, l) => is_named(&l.join(" ")) || NUMBERED.captures(&l[0]).is_some_and(|c| is_named(&c[3]) || c[1].len() <= 2),
            Item::Para(l) => long(l) || l[0].to_lowercase().starts_with("abstract"),
            _ => false,
        })
        .unwrap_or(0);
    let mut out = Vec::new();
    for (i, item) in items.into_iter().enumerate() {
        match item {
            Item::Para(l) | Item::Heading(_, l) if i < start => out.push(Item::Front(l)),
            // "Abstract. We propose…" in one paragraph.
            Item::Para(mut l) if i == start && l[0].len() > 9 && l[0].to_lowercase().starts_with("abstract") => {
                l[0] = l[0][8..].trim_start_matches([' ', '.', ':', '—', '–', '-']).to_string();
                out.push(Item::Heading(2, vec!["Abstract".into()]));
                out.push(Item::Para(l));
            }
            item => out.push(item),
        }
    }
    out
}

// ---- Taking a page apart ---------------------------------------------------------------------

/// Splits a page's lines at the gap between the columns.
fn columns(ls: Vec<Line>, gx: Option<f64>) -> Vec<Seg> {
    let Some(gx) = gx else {
        return ls.into_iter().map(|l| Seg::new(l, Region::Full)).collect();
    };
    let mut out = Vec::new();
    let (mut left, mut right): (Vec<Glyph>, Vec<Glyph>) = (Vec::new(), Vec::new());
    for l in ls {
        if l.crosses(gx) {
            out.push(Seg::new(l, Region::Full));
        } else {
            let (a, b): (Vec<Glyph>, Vec<Glyph>) = l.glyphs.into_iter().partition(|g| g.x < gx);
            left.extend(a);
            right.extend(b);
        }
    }
    // Each column's glyphs are grouped into lines again on their own, so a superscript in one
    // column never joins a line of the other.
    out.extend(lines(left).into_iter().map(|l| Seg::new(l, Region::Left)));
    out.extend(lines(right).into_iter().map(|l| Seg::new(l, Region::Right)));
    out.sort_by(|a, b| a.line.y.total_cmp(&b.line.y));
    out
}

/// Where to cut beside a caption that has its line to itself while the text next to the figure runs on at other
/// heights: just past the edge of that text, since the figure may be wider than its caption.
fn alone_beside(segs: &[Seg], i: usize) -> Option<f64> {
    let c = &segs[i];
    let label = CAPTION.captures(&c.text)?;
    let bold = c.line.glyphs.iter().take(6).all(|g| g.style & style::BOLD != 0);
    if label[3].is_empty() && !bold {
        return None;
    }
    let near = |s: &&Seg| s.region == c.region && (s.line.y - c.line.y).abs() < 60.;
    // Another caption there is a figure of its own; it is told apart by its own line.
    if segs.iter().enumerate().any(|(k, s)| k != i && near(&s) && CAPTION.captures(&s.text).is_some_and(|m| !m[3].is_empty())) {
        return None;
    }
    let pad = 0.5 * c.line.size;
    let edge = |left: bool| {
        let beside: Vec<&Seg> = segs
            .iter()
            .filter(near)
            .filter(|s| s.prose_words() >= 3 && if left { s.area.x1 < c.area.x0 - pad } else { s.area.x0 > c.area.x1 + pad })
            .collect();
        if beside.len() < 3 {
            None
        } else if left {
            Some(beside.iter().map(|s| s.area.x1).fold(f64::MIN, f64::max) + 0.35 * c.line.size)
        } else {
            Some(beside.iter().map(|s| s.area.x0).fold(f64::MAX, f64::min) - 0.35 * c.line.size)
        }
    };
    edge(true).or_else(|| edge(false))
}

/// Separates text that runs beside a figure from the figure's caption, and captions that stand
/// side by side: cuts the lines around a caption at the gap next to it.
fn split_beside(segs: Vec<Seg>) -> Vec<Seg> {
    let mut segs = segs;
    let mut done: Vec<(f64, f64)> = Vec::new();
    while let Some((i, gx)) = segs.iter().enumerate().find_map(|(i, s)| {
        let fresh = |gx: f64| !done.iter().any(|(x, y)| (x - gx).abs() < 1. && (y - s.line.y).abs() < 1.);
        if let Some(gx) = alone_beside(&segs, i).filter(|gx| fresh(*gx)) {
            return Some((i, gx));
        }
        let runs = s.line.runs();
        (1..runs.len()).find_map(|k| {
            let end = s.line.glyphs[..runs[k].start].iter().map(|g| g.end).fold(0., f64::max);
            let start = s.line.glyphs[runs[k].start].x;
            let caption = |r: &std::ops::Range<usize>| {
                CAPTION.captures(&s.line.plain(r.start..s.line.glyphs.len())).is_some_and(|c| !c[3].is_empty())
            };
            let gx = (end + start) / 2.;
            (start - end > 0.9 * s.line.size && fresh(gx) && (caption(&runs[k]) || k == 1 && caption(&runs[0]))).then_some((i, gx))
        })
    }) {
        done.push((gx, segs[i].line.y));
        let cuttable = |s: &Seg| {
            !s.line.glyphs.iter().any(|g| g.x < gx && g.end > gx)
                && {
                    let left = s.line.glyphs.iter().filter(|g| g.x < gx).map(|g| g.end).fold(f64::MIN, f64::max);
                    let right = s.line.glyphs.iter().filter(|g| g.x > gx).map(|g| g.x).fold(f64::MAX, f64::min);
                    right - left > 0.45 * s.line.size
                }
        };
        let region = segs[i].region;
        let close = |a: &Seg, b: &Seg| (a.line.y - b.line.y).abs() < 60.;
        let mut lo = i;
        while lo > 0 && segs[lo - 1].region == region && cuttable(&segs[lo - 1]) && close(&segs[lo - 1], &segs[lo]) {
            lo -= 1;
        }
        let mut hi = i;
        while hi + 1 < segs.len() && segs[hi + 1].region == region && cuttable(&segs[hi + 1]) && close(&segs[hi + 1], &segs[hi]) {
            hi += 1;
        }
        let tail = segs.split_off(hi + 1);
        let middle = segs.split_off(lo);
        let (mut a, mut b) = (Vec::new(), Vec::new());
        for g in middle.into_iter().flat_map(|s| s.line.glyphs) {
            if g.x < gx { a.push(g) } else { b.push(g) }
        }
        let mut cut: Vec<Seg> = lines(a).into_iter().map(|l| Seg::new(l, Region::Left)).collect();
        cut.extend(lines(b).into_iter().map(|l| Seg::new(l, Region::Right)));
        cut.sort_by(|a, b| a.line.y.total_cmp(&b.line.y));
        segs.extend(cut);
        segs.extend(tail);
        if done.len() > 12 {
            break;
        }
    }
    segs
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Figure,
    Table,
    Algorithm,
}

struct Caption {
    kind: Kind,
    segs: Vec<usize>,
    area: Area,
    region: Region,
}

struct Float {
    area: Area,
    caption: Vec<usize>,
    /// The table's lines, when they could be read as rows.
    rows: Option<Vec<Line>>,
}

struct Floats<'a> {
    look: &'a Look,
    segs: &'a [Seg],
    graphics: &'a [Graphic],
    used: Vec<bool>,
    taken: Vec<bool>,
    text: Area,
    gx: Option<f64>,
    /// Whether this paper's tables stand below their captions, once that is known.
    tables_below: Option<bool>,
}

impl<'a> Floats<'a> {
    fn new(look: &'a Look, segs: &'a [Seg], graphics: &'a [Graphic], text: Area, gx: Option<f64>, tables_below: Option<bool>) -> Self {
        Floats { look, segs, graphics, used: vec![false; segs.len()], taken: vec![false; graphics.len()], text, gx, tables_below }
    }

    /// Full lines of running text, which a figure or table never contains.
    fn is_prose(&self, i: usize, width: f64) -> bool {
        let s = &self.segs[i];
        let width = if s.region != Region::Full && self.gx.is_some() { width.min(0.5 * self.text.width()) } else { width };
        let letters = s.text.chars().filter(|c| c.is_alphabetic()).count();
        // The header of a table ("Dataset Size, Success Rate …") has hardly a word in small letters.
        let small = s.text.split_whitespace().filter(|w| w.chars().next().is_some_and(char::is_lowercase)).count();
        s.words() >= 6
            && small >= 2
            && s.line.size > 0.93 * self.look.body
            && s.area.width() > 0.5 * width
            && letters * 10 > s.text.chars().filter(|c| !c.is_whitespace()).count() * 7
            && s.line.runs().len() <= 2
            && !self.graphics.iter().any(|g| {
                matches!(g.kind, GraphicKind::Image | GraphicKind::Form) && area(g).holds(s.area.mid(), 0.)
            })
    }

    fn captions(&self) -> Vec<Caption> {
        let mut out: Vec<Caption> = Vec::new();
        for (i, s) in self.segs.iter().enumerate() {
            if out.iter().any(|c| c.segs.contains(&i)) {
                continue;
            }
            let Some(m) = CAPTION.captures(&s.text) else { continue };
            let above = self.segs[..i]
                .iter()
                .rev()
                .find(|a| a.region == s.region && a.area.x0 < s.area.x1 && s.area.x0 < a.area.x1);
            let gap = above.map_or(f64::MAX, |a| s.line.y - a.line.y);
            // "…as shown in / Figure 3. We…" is a line of a paragraph.
            let in_text = gap < 1.35 * s.line.size
                && above.is_some_and(|a| (a.line.size - s.line.size).abs() < 0.05 * s.line.size && a.words() >= 5);
            let label = m[1].len() + m[2].len();
            let bold = s.line.glyphs.iter().take(label.min(6)).all(|g| g.style & style::BOLD != 0) && !self.look.bold_body;
            let alone = s.text.len() <= m[0].len() + 1;
            let marked = !m[3].is_empty() || bold || alone || s.line.size < 0.93 * self.look.body && gap > 1.6 * s.line.size;
            if in_text && !bold || !marked {
                continue;
            }
            let word = m[1].to_lowercase();
            let kind = if word.contains("tab") {
                Kind::Table
            } else if word.contains("algo") || word.contains("listing") {
                Kind::Algorithm
            } else {
                Kind::Figure
            };
            let mut segs = vec![i];
            let mut area = s.area;
            let mut last = i;
            let mut pitch = f64::MAX;
            for (j, n) in self.segs.iter().enumerate().skip(i + 1) {
                let dy = n.line.y - self.segs[last].line.y;
                // The short last line of a caption across both columns lies in the left one.
                let tail = s.region == Region::Full && (n.area.x0 - area.x0).abs() < 3. && dy < 1.35 * s.line.size;
                if n.region != s.region && !tail || n.area.x0 > area.x1 || n.area.x1 < area.x0 {
                    continue;
                }
                let same = (n.line.size - s.line.size).abs() < 0.08 * s.line.size;
                if kind == Kind::Algorithm || dy > (1.25 * pitch).min(1.75 * s.line.size) || !same || CAPTION.captures(&n.text).is_some_and(|c| !c[3].is_empty()) {
                    // A label alone on its line has its title on the next (`TABLE I`).
                    if !(alone && segs.len() == 1 && same && dy < 2.2 * s.line.size && n.line.runs().len() == 1 && kind != Kind::Algorithm) {
                        break;
                    }
                }
                // A table's header row right below a one-line caption.
                if kind == Kind::Table && n.line.runs().len() >= 3 {
                    break;
                }
                if dy > 0.5 * s.line.size && !(alone && segs.len() == 1) {
                    pitch = pitch.min(dy);
                }
                segs.push(j);
                area.add(n.area);
                last = j;
            }
            out.push(Caption { kind, segs, area, region: s.region });
        }
        out
    }

    /// The columns a caption's figure may take up.
    fn span(&self, c: &Caption) -> (f64, f64) {
        let full = (self.text.x0, self.text.x1);
        match (c.region, self.gx) {
            (Region::Full, _) => full,
            (r, gx) => {
                // Text beside a wrapped figure ends where the caption's column starts.
                let edge = gx.unwrap_or_else(|| {
                    let other = if r == Region::Left { Region::Right } else { Region::Left };
                    let near = self.segs.iter().filter(|s| s.region == other && (s.line.y - c.area.y0).abs() < 90.);
                    if r == Region::Left {
                        near.map(|s| s.area.x0).fold(self.text.x1, f64::min)
                    } else {
                        near.map(|s| s.area.x1).fold(self.text.x0, f64::max)
                    }
                });
                // A figure across both columns with a short caption under it.
                // One with another caption in between is that caption's.
                let others = |g: &Graphic| {
                    self.segs.iter().enumerate().any(|(i, s)| {
                        let y = s.area.mid().1;
                        !c.segs.contains(&i) && (y > g.y1 - 2. && y < c.area.y0 || y < g.y0 + 2. && y > c.area.y1) && CAPTION.captures(&s.text).is_some_and(|m| !m[3].is_empty())
                    })
                };
                let wide = gx.is_some()
                    && self.graphics.iter().any(|g| {
                        g.kind != GraphicKind::Rule
                            && g.x0 < edge - 25.
                            && g.x1 > edge + 25.
                            && (c.area.y0 - g.y1).abs().min((g.y0 - c.area.y1).abs()) < 45.
                            && !others(g)
                    })
                    || gx.is_some() && self.spreads(c, edge);
                if wide {
                    full
                } else if r == Region::Left {
                    (full.0, edge)
                } else {
                    (edge, full.1)
                }
            }
        }
    }

    /// Whether the drawing over a caption goes on in the other column, where nothing else explains
    /// it.
    fn spreads(&self, c: &Caption, edge: f64) -> bool {
        let band = (c.area.y0 - 130., c.area.y0 - 4.);
        let there = |a: &Area| (a.mid().0 < edge) != (c.area.mid().0 < edge) && a.y1 > band.0 && a.y0 < band.1;
        let drawn = |own: bool| {
            let mut a = Area::NONE;
            let near = |g: &&Graphic| g.kind != GraphicKind::Rule && g.y1 > band.0 && g.y0 < band.1;
            self.graphics.iter().filter(near).map(area).filter(|g| there(g) != own).for_each(|g| a.add(g));
            a
        };
        let (own, other) = (drawn(true), drawn(false));
        !own.is_empty()
            && !other.is_empty()
            && (own.y1 - other.y1).abs() < 40.
            && !self.segs.iter().enumerate().any(|(i, s)| {
                there(&s.area)
                    && s.area.y1 > other.y0
                    && (self.is_prose(i, 0.5 * self.text.width()) || CAPTION.is_match(&s.text))
            })
            && !self.segs.iter().any(|s| {
                CAPTION.is_match(&s.text) && (s.area.mid().0 < edge) != (c.area.mid().0 < edge) && (s.line.y - c.area.y0).abs() < 60.
            })
    }

    /// The nearest running text or caption above (`up`) or below `y`.
    fn stop(&self, (x0, x1): (f64, f64), y: f64, up: bool, captions: &[Caption], own: usize) -> f64 {
        let captioned = |i: usize| captions.iter().enumerate().any(|(k, c)| k != own && c.segs.contains(&i));
        let hits = self.segs.iter().enumerate().filter(|(i, s)| {
            s.area.x0 < x1 - 8.
                && s.area.x1 > x0 + 8.
                && if up { s.area.y1 <= y + 2. } else { s.area.y0 >= y - 2. }
                && !captions[own].segs.contains(i)
                && (captioned(*i) || self.is_prose(*i, x1 - x0) || self.is_heading(s))
        });
        if up { hits.map(|(_, s)| s.area.y1).fold(0., f64::max) } else { hits.map(|(_, s)| s.area.y0).fold(f64::MAX, f64::min) }
    }

    fn is_heading(&self, s: &Seg) -> bool {
        s.line.size >= 0.98 * self.look.body
            && s.share(style::BOLD) > 0.8
            && NUMBERED.captures(&s.text).is_some_and(|c| c[3].chars().next().is_some_and(char::is_uppercase))
            && s.words() <= 12
            && s.line.runs().len() <= 2
    }

    /// The picture that fills the space between a caption and the text beyond it.
    fn picture(&self, span: (f64, f64), y0: f64, y1: f64) -> Option<Area> {
        let inside = |a: &Area| {
            let (x, _) = a.mid();
            x >= span.0 - 4. && x <= span.1 + 4. && a.y0 >= y0 - 6. && a.y1 <= y1 + 6.
        };
        let mut r = Area::NONE;
        for g in self.graphics.iter().zip(&self.taken).filter(|(g, t)| !**t && g.kind != GraphicKind::Rule).map(|(g, _)| g) {
            if inside(&area(g)) {
                r.add(area(g));
            }
        }
        if r.is_empty() || r.width() < 25. || r.height() < 18. {
            return None;
        }
        // Titles and axis labels set as text around the drawing.
        for _ in 0..3 {
            for (s, used) in self.segs.iter().zip(&self.used) {
                let close = s.area.y1 > r.y0 - 1.3 * s.line.size && s.area.y0 < r.y1 + 2.6 * s.line.size;
                // The end of a paragraph above the figure is not its title.
                let body = s.area.y1 < r.y0
                    && (s.line.size - self.look.body).abs() < 0.04 * self.look.body
                    && (s.area.x0 - span.0).abs() < 4.
                    && s.words() >= 2;
                if !used && close && !body && inside(&s.area) {
                    r.add(s.area);
                }
            }
        }
        Some(r)
    }

    /// The ruled or aligned rows next to a table's caption.
    fn grid(&self, span: (f64, f64), y0: f64, y1: f64, below: bool) -> Option<Area> {
        let mut rules: Vec<Area> = self
            .graphics
            .iter()
            .zip(&self.taken)
            .filter(|(g, t)| !**t && g.kind == GraphicKind::Rule)
            .map(|(g, _)| area(g))
            .filter(|a| a.width() > 14. && a.x0 > span.0 - 12. && a.x1 < span.1 + 12. && a.y0 >= y0 - 3. && a.y1 <= y1 + 3.)
            .collect();
        rules.sort_by(|a, b| a.y0.total_cmp(&b.y0));
        let mut r = Area::NONE;
        let near = if below { rules.first().is_some_and(|a| a.y0 - y0 < 42.) } else { rules.last().is_some_and(|a| y1 - a.y1 < 42.) };
        if near && rules.len() >= 2 {
            // The rules over and under a table are equally long; what lies past them is another.
            let first = if below { rules[0] } else { rules[rules.len() - 1] };
            let twins = |a: &&Area| (a.x0 - first.x0).abs() < 4. && (a.x1 - first.x1).abs() < 4.;
            let same = rules.iter().filter(twins).count() >= 2;
            rules.iter().filter(|a| !same || twins(a)).for_each(|a| r.add(*a));
        }
        let mut rows: Vec<&Seg> = self
            .segs
            .iter()
            .zip(&self.used)
            .filter(|(s, u)| !**u && s.area.x1 > span.0 && s.area.x0 < span.1 && s.area.y0 >= y0 - 2. && s.area.y1 <= y1 + 2.)
            .map(|(s, _)| s)
            .collect();
        if r.is_empty() {
            // No rules: rows of two or more cells, one after the other.
            if !below {
                rows.reverse();
            }
            let mut last = if below { y0 } else { y1 };
            let mut n = 0;
            for s in rows {
                let gap = if below { s.area.y0 - last } else { last - s.area.y1 };
                if gap > 2.4 * s.line.size || s.line.runs().len() < 2 && n < 1 {
                    break;
                }
                n += usize::from(s.line.runs().len() >= 2);
                r.add(s.area);
                last = if below { s.area.y1 } else { s.area.y0 };
            }
            return (n >= 2).then_some(r);
        }
        for s in rows {
            if r.holds(s.area.mid(), 3.) {
                r.add(s.area);
            }
        }
        (r.height() > 12.).then_some(r)
    }

    /// A table of running text, as examples of answers are: what lies between equally long rules, the first of them
    /// next to the caption.
    fn ruled(&self, span: (f64, f64), c: &Caption, captions: &[Caption], own: usize) -> Option<Area> {
        let clear = |y0: f64, y1: f64| {
            !captions.iter().enumerate().any(|(k, o)| k != own && o.area.x0 < span.1 && o.area.x1 > span.0 && o.area.mid().1 > y0 && o.area.mid().1 < y1)
        };
        let side = |below: bool| {
            let mut rules: Vec<Area> = self
                .graphics
                .iter()
                .zip(&self.taken)
                .filter(|(g, t)| !**t && g.kind == GraphicKind::Rule)
                .map(|(g, _)| area(g))
                .filter(|a| a.width() > 0.5 * (span.1 - span.0) && a.x0 > span.0 - 12. && a.x1 < span.1 + 12.)
                .filter(|a| if below { a.y0 > c.area.y1 - 3. } else { a.y1 < c.area.y0 + 3. })
                .collect();
            rules.sort_by(|a, b| if below { a.y0.total_cmp(&b.y0) } else { b.y1.total_cmp(&a.y1) });
            let first = *rules.first().filter(|a| if below { a.y0 - c.area.y1 < 30. } else { c.area.y0 - a.y1 < 30. })?;
            let mut r = first;
            let mut n = 0;
            for a in rules.iter().filter(|a| (a.x0 - first.x0).abs() < 4. && (a.x1 - first.x1).abs() < 4.) {
                if !clear(r.y0.min(a.y0), r.y1.max(a.y1)) {
                    break;
                }
                r.add(*a);
                n += 1;
            }
            (n >= 2 && r.height() > 24.).then_some(r)
        };
        let first = self.tables_below.unwrap_or(true);
        side(first).or_else(|| side(!first))
    }

    /// Where the tables stand that have something on one side of their caption only: below it (`.0`), above it (`.1`).
    fn table_sides(&self) -> (usize, usize) {
        let captions = self.captions();
        let mut n = (0, 0);
        for (k, c) in captions.iter().enumerate().filter(|(_, c)| c.kind == Kind::Table) {
            let span = self.span(c);
            let above = self.grid(span, self.stop(span, c.area.y0, true, &captions, k), c.area.y0, false);
            let below = self.grid(span, c.area.y1, self.stop(span, c.area.y1, false, &captions, k), true);
            match (above, below) {
                (None, Some(b)) if b.y0 - c.area.y1 < 42. => n.0 += 1,
                (Some(a), None) if c.area.y0 - a.y1 < 42. => n.1 += 1,
                _ => {}
            }
        }
        n
    }

    fn take(&mut self, a: Area) {
        for (s, u) in self.segs.iter().zip(&mut self.used) {
            *u |= a.holds(s.area.mid(), 1.);
        }
        for (g, t) in self.graphics.iter().zip(&mut self.taken) {
            *t |= a.holds(area(g).mid(), 1.) || a.overlap(&area(g)) > 0.5;
        }
    }

    fn find(&mut self) -> Vec<Float> {
        let captions = self.captions();
        for i in captions.iter().flat_map(|c| &c.segs) {
            self.used[*i] = true;
        }
        let mut out = Vec::new();
        // Tables first: a figure's space then can't reach over a table's rules and rows.
        let mut order: Vec<usize> = (0..captions.len()).collect();
        order.sort_by_key(|i| captions[*i].kind == Kind::Figure);
        for k in order {
            let c = &captions[k];
            let span = self.span(c);
            let top = self.stop(span, c.area.y0, true, &captions, k);
            let bottom = self.stop(span, c.area.y1, false, &captions, k);
            let above = |f: &Self| (c.area.y0 - top > 14.).then(|| f.picture(span, top, c.area.y0)).flatten();
            let below = |f: &Self| (bottom - c.area.y1 > 14.).then(|| f.picture(span, c.area.y1, bottom)).flatten();
            let region = match c.kind {
                Kind::Figure => above(self).or_else(|| below(self)),
                Kind::Table => {
                    let near = |a: &Option<Area>, below: bool| {
                        a.map_or(f64::MAX, |a| if below { a.y0 - c.area.y1 } else { c.area.y0 - a.y1 })
                    };
                    let (a, b) = (self.grid(span, top, c.area.y0, false), self.grid(span, c.area.y1, bottom, true));
                    // Between two tables the nearer one may be the other caption's.
                    let below_first = match self.tables_below {
                        Some(below) if near(&a, false) < 42. && near(&b, true) < 42. => below,
                        _ => near(&b, true) <= near(&a, false) + 4.,
                    };
                    let best = if below_first { b.or(a) } else { a.or(b) };
                    best.or_else(|| self.ruled(span, c, &captions, k)).or_else(|| below(self)).or_else(|| above(self))
                }
                Kind::Algorithm => {
                    let mut rules: Vec<Area> = self
                        .graphics
                        .iter()
                        .filter(|g| g.kind == GraphicKind::Rule && g.x1 - g.x0 > 0.3 * (span.1 - span.0))
                        .map(area)
                        .filter(|a| a.x0 > span.0 - 12. && a.x1 < span.1 + 12. && a.y0 > c.area.y0 - 14.)
                        .collect();
                    rules.sort_by(|a, b| a.y0.total_cmp(&b.y0));
                    let mut r = c.area;
                    // The rule over the title, the one under it and the one that ends the steps.
                    rules.iter().take(3).for_each(|a| r.add(*a));
                    (rules.len() >= 2 && r.height() > 30.).then_some(r)
                }
            };
            let Some(mut region) = region else {
                out.push(Float { area: Area::NONE, caption: c.segs.clone(), rows: None });
                continue;
            };
            let mut rows = None;
            if c.kind == Kind::Table {
                let drawn = self.graphics.iter().any(|g| {
                    matches!(g.kind, GraphicKind::Image | GraphicKind::Form) && region.holds(area(g).mid(), 0.)
                });
                let inside: Vec<Line> = self
                    .segs
                    .iter()
                    .zip(&self.used)
                    .filter(|(s, u)| !**u && region.holds(s.area.mid(), 2.))
                    .map(|(s, _)| s.line.clone())
                    .collect();
                rows = (!drawn && inside.len() >= 2).then_some(inside);
            }
            self.take(region);
            region.y0 -= 2.;
            region.y1 += 2.;
            // A table of running text has its own rules for an edge.
            let (top, bottom) = if region.y0 < top - 8. || region.y1 > bottom + 8. { (region.y0 - 0.5, region.y1 + 0.5) } else { (top, bottom) };
            // Neither the caption nor the text beyond belongs in the picture.
            if c.kind != Kind::Algorithm {
                if region.mid().1 < c.area.mid().1 {
                    region.y1 = region.y1.min(c.area.y0 - 0.5);
                    region.y0 = region.y0.max(top + 0.5);
                } else {
                    region.y0 = region.y0.max(c.area.y1 + 0.5);
                    region.y1 = region.y1.min(bottom - 0.5);
                }
            }
            out.push(Float { area: region, caption: c.segs.clone(), rows });
        }
        let found: Vec<Area> = out.iter().map(|f: &Float| f.area).filter(|a| !a.is_empty()).collect();
        out.extend(self.loose(&found));
        out
    }

    /// Pictures without a caption.
    fn loose(&mut self, found: &[Area]) -> Vec<Float> {
        let mut clusters: Vec<(Area, usize, bool)> = Vec::new();
        for (g, _) in self.graphics.iter().zip(&self.taken).filter(|(g, t)| !**t && !matches!(g.kind, GraphicKind::Rule | GraphicKind::Label)) {
            let mut c = (area(g), 1, matches!(g.kind, GraphicKind::Image | GraphicKind::Form));
            clusters.retain(|o| {
                let joins = o.0.near(&c.0, 9.);
                if joins {
                    c = ({ let mut a = c.0; a.add(o.0); a }, c.1 + o.1, c.2 || o.2);
                }
                !joins
            });
            clusters.push(c);
        }
        let mut out = Vec::new();
        for (mut a, n, picture) in clusters {
            if a.width() < 60. || a.height() < 36. || !(picture || n >= 8) || found.iter().any(|f| f.overlap(&a) > 0.3) {
                continue;
            }
            let inside: Vec<usize> = (0..self.segs.len()).filter(|i| !self.used[*i] && a.holds(self.segs[*i].area.mid(), 2.)).collect();
            // A coloured box around text is text.
            let words: usize = inside.iter().filter(|i| self.segs[**i].line.runs().len() <= 2).map(|i| self.segs[*i].prose_words()).sum();
            if words >= 25 && (words as f64) * 1100. > a.width() * a.height() {
                continue;
            }
            for i in inside {
                a.add(self.segs[i].area);
            }
            self.take(a);
            out.push(Float { area: a, caption: Vec::new(), rows: None });
        }
        out
    }
}

// ---- Reading ---------------------------------------------------------------------------------

/// The last line read, to decide whether the next one continues its paragraph.
struct Prev {
    y: f64,
    size: f64,
    /// Left edge relative to the column's margin.
    indent: f64,
    ends_sentence: bool,
    column: (usize, usize),
    /// Ended well before the column's right edge.
    short: bool,
    alone: bool,
    bold: bool,
}

struct Reader<'a> {
    look: Look,
    tables_below: Option<bool>,
    b: &'a mut Builder,
    out: Vec<Item>,
    para: Vec<String>,
    /// Figures and notes met inside a paragraph; they follow it.
    pending: Vec<Item>,
    prev: Option<Prev>,
    refs: bool,
    refs_hang: bool,
    toc: bool,
}

impl Reader<'_> {
    fn flush(&mut self) {
        // Lone letters are the labels of a figure's panels.
        if self.para.iter().map(|l| l.trim().chars().count()).sum::<usize>() <= 2 && !self.para.iter().any(|l| l.contains('⟦')) {
            self.para.clear();
        }
        if !self.para.is_empty() {
            self.out.push(Item::Para(std::mem::take(&mut self.para)));
        }
        self.out.append(&mut self.pending);
    }

    fn page(&mut self, no: usize, sheet: Laid) {
        let Laid { segs, graphics, text, gx } = sheet;
        let mut finder = Floats::new(&self.look, &segs, &graphics, text, gx, self.tables_below);
        let floats = finder.find();
        let used = finder.used;
        let captions: Vec<Vec<Seg>> =
            floats.iter().map(|f| f.caption.iter().map(|i| segs[*i].clone()).collect()).collect();
        let mut rest: Vec<Seg> = segs.into_iter().zip(used).filter(|(_, u)| !u).map(|(s, _)| s).collect();
        // Each float takes the place of its caption (or of itself) in the page.
        for (k, f) in floats.iter().enumerate() {
            let mut a = if f.area.is_empty() { Area::NONE } else { f.area };
            captions[k].iter().for_each(|s| a.add(s.area));
            let region = match gx {
                Some(gx) if a.x1 <= gx + 6. => Region::Left,
                Some(gx) if a.x0 >= gx - 6. => Region::Right,
                _ => captions[k].first().map_or(Region::Full, |s| s.region),
            };
            let y = if captions[k].is_empty() { a.y1 } else { captions[k][0].line.y };
            let line = Line { y, size: self.look.body, glyphs: Vec::new() };
            rest.push(Seg { line, region, area: a, text: String::new(), float: Some(k) });
        }
        rest.sort_by(|a, b| a.line.y.total_cmp(&b.line.y));
        let title = (no == 0).then(|| title_size(&rest, self.look.body)).flatten();
        let mut floats: Vec<Option<Float>> = floats.into_iter().map(Some).collect();
        for (c, column) in reading_order(rest).into_iter().enumerate() {
            self.column((no, c), column, &graphics, &mut floats, &captions, title);
        }
    }

    fn float(&mut self, page: usize, f: Float, caption: &[Seg]) -> Option<Item> {
        let caption: Vec<String> = caption.iter().map(|s| render(&s.line.glyphs, &s.line, Style::Text, self.b)).collect();
        if f.area.is_empty() {
            return (!caption.is_empty()).then_some(Item::Para(caption));
        }
        let crop = Crop { page, area: f.area };
        let rows = f.rows.and_then(|r| table_rows(&r, self.b));
        Some(match rows {
            Some(rows) => Item::Table { rows, crop, caption },
            None => Item::Figure { crop, caption },
        })
    }

    /// Reads one column (or a full-width stretch) from top to bottom.
    fn column(
        &mut self,
        at: (usize, usize),
        segs: Vec<Seg>,
        graphics: &[Graphic],
        floats: &mut [Option<Float>],
        captions: &[Vec<Seg>],
        title: Option<f64>,
    ) {
        let body = self.look.body;
        let prose: Vec<&Seg> = segs.iter().filter(|s| s.float.is_none()).collect();
        let ls: Vec<Line> = prose.iter().map(|s| s.line.clone()).collect();
        let pitch = median_pitch(&ls);
        let left = margin(&prose);
        let right = prose.iter().map(|s| s.area.x1).fold(0., f64::max);
        let full = prose.iter().filter(|s| s.area.x1 > right - s.line.size).count();
        let short_by = if full * 5 >= prose.len() * 2 { 1.5 * body } else { 0.25 * (right - left) };
        // Small text at the foot of the column: footnotes.
        let big = prose.iter().filter(|s| s.line.size > 0.93 * body).count();
        let mut notes = segs.len();
        if big >= 4 && !self.refs {
            while notes > 0 && (segs[notes - 1].float.is_some() || segs[notes - 1].line.size < 0.93 * body) {
                notes -= 1;
            }
        }
        if self.refs {
            let deep = prose.iter().filter(|s| s.area.x0 - left > 0.5 * s.line.size).count();
            self.refs_hang = deep * 10 >= prose.len() * 3 || left_most(&prose) < left - 0.5 * body;
        }
        let equations = equations(&segs[..notes], graphics, left, right, body);
        let mut note: Vec<String> = Vec::new();
        let mut i = 0;
        while i < segs.len() {
            let s = &segs[i];
            if let Some(k) = s.float {
                if let Some(item) = floats[k].take().and_then(|f| self.float(at.0, f, &captions[k])) {
                    if self.para.is_empty() { self.out.push(item) } else { self.pending.push(item) }
                }
                if let Some(p) = &mut self.prev {
                    p.column.1 = usize::MAX;
                }
                i += 1;
                continue;
            }
            let l = &s.line;
            if i >= notes {
                let starts = s.text.starts_with(|c: char| c.is_ascii_digit() || "∗*†‡§¶".contains(c))
                    || l.glyphs.first().is_some_and(|g| g.size < 0.85 * l.size);
                if starts && !note.is_empty() {
                    self.pending.push(Item::Note(std::mem::take(&mut note)));
                }
                note.push(render(&l.glyphs, l, Style::Text, self.b));
                i += 1;
                continue;
            }
            if let Some((n, item)) = equations.get(&i) {
                let item = self.equation(at.0, &segs[i..i + n], *item);
                self.flush();
                self.out.push(item);
                // "where …" after an equation starts a paragraph of its own.
                self.prev = None;
                i += n;
                continue;
            }
            if TOC_LINE.is_match(&s.text) || COPYRIGHT.is_match(&s.text) && l.size < 0.95 * body || self.toc && s.text.ends_with(|c: char| c.is_ascii_digit()) && s.words() <= 14 {
                i += 1;
                continue;
            }
            let c = if self.refs { 0 } else { code_len(&segs[i..].iter().map_while(|s| s.float.is_none().then(|| s.line.clone())).collect::<Vec<_>>()) };
            if c > 0 {
                let text = segs[i..i + c]
                    .iter()
                    .map(|s| render(&s.line.glyphs, &s.line, Style::Code, self.b))
                    .collect::<Vec<_>>()
                    .join("\n");
                self.flush();
                self.out.push(Item::Block(Block::Static { text, code: true }));
                self.prev = None;
                i += c;
                continue;
            }
            let gap = self.prev.as_ref().filter(|p| p.column == at).map_or(f64::MAX, |p| l.y - p.y);
            let head = self.heading(&segs[i..notes], gap.min(f64::MAX), title);
            if let Some((n, level)) = head {
                let text: Vec<String> =
                    segs[i..i + n].iter().map(|s| render(&s.line.glyphs, &s.line, Style::Text, self.b)).collect();
                self.flush();
                let joined = squash(&text.join(" "));
                self.toc = matches!(joined.as_str(), "contents" | "tableofcontents");
                let bare = joined.trim_start_matches(|c: char| c.is_ascii_digit());
                self.refs = matches!(bare, "references" | "bibliography" | "referencesandnotes" | "literaturecited");
                if level == 1 {
                    self.out.push(Item::Title(text.join(" ")));
                } else if !self.toc {
                    self.out.push(Item::Heading(level, text));
                }
                self.prev = None;
                i += n;
                continue;
            }
            let indent = s.area.x0 - left;
            let bold = s.share(style::BOLD) > 0.9 && !self.look.bold_body;
            // A centered or deeply indented line (author, label) stands alone, but text wrapped
            // over two centered lines stays one piece.
            let alone = indent > 4. * l.size;
            let new = match &self.prev {
                None => true,
                Some(p) => {
                    let same = (p.size - l.size).abs() <= 0.12 * p.size.max(l.size);
                    let shifted = (indent - p.indent).abs() > 0.5 * l.size;
                    let entry = self.refs
                        && (REFERENCE.is_match(&s.text) || self.refs_hang && indent < p.indent.min(0.) + 0.3 * l.size && (p.short || p.ends_sentence || p.indent > 0.5 * l.size));
                    if BULLET.is_match(&s.text) && (gap > 1.2 * pitch || p.short || p.ends_sentence) || entry {
                        true
                    } else if self.refs && REFERENCE.is_match(self.para.first().map_or("", String::as_str)) {
                        !same
                    } else if p.column != at {
                        // The next column or page, or past a figure: the paragraph goes on when
                        // the last line ran to the edge and this one isn't indented.
                        !same || p.alone != alone || p.short || p.ends_sentence && (indent > 0.5 * l.size || p.bold != bold)
                    } else if p.alone || alone {
                        !(p.alone && alone && same && gap > 0. && gap <= 1.8 * l.size)
                    } else {
                        !same
                            || gap > (1.45 * pitch).min(2.2 * l.size)
                            || shifted && p.short
                            // A first-line indent after a line that filled the column.
                            || p.ends_sentence && indent - p.indent > 0.7 * l.size && indent < 3.5 * l.size && !self.refs
                    }
                }
            };
            if new {
                self.flush();
            }
            // "Training objective. We minimise…": a bold name in front of its paragraph.
            let named = if new && !self.refs && !self.look.bold_body { run_in(s) } else { 0 };
            if named > 0 {
                let name = render(&l.glyphs[..named], l, Style::Text, self.b);
                self.out.push(Item::Heading(4, vec![name.trim_end_matches(['.', ':']).to_string()]));
            }
            let text = render(&l.glyphs[named..], l, Style::Text, self.b);
            let ends_sentence = text.trim_end().trim_end_matches([')', '”', '"', '’']).ends_with(['.', ':', '?', '!']);
            self.para.push(text);
            self.prev = Some(Prev { y: l.y, size: l.size, indent, short: s.area.x1 < right - short_by, ends_sentence, alone, column: at, bold });
            i += 1;
        }
        if !note.is_empty() {
            self.pending.push(Item::Note(note));
        }
        if self.para.is_empty() {
            self.out.append(&mut self.pending);
        }
    }

    /// Whether these lines start with a heading: how many lines it takes and its level.
    fn heading(&self, segs: &[Seg], gap: f64, title: Option<f64>) -> Option<(usize, u8)> {
        let s = &segs[0];
        let l = &s.line;
        let body = self.look.body;
        let next = |k: usize| segs.get(k).filter(|n| n.float.is_none() && n.line.y - segs[k - 1].line.y < 1.75 * l.size);
        if let Some(t) = title.filter(|t| (l.size - t).abs() < 0.05 * t) {
            let n = 1 + (1..segs.len()).take_while(|k| next(*k).is_some_and(|n| (n.line.size - t).abs() < 0.05 * t)).count();
            return Some((n, 1));
        }
        // The PDF's own bookmarks name the sections.
        let mut joined = String::new();
        for k in 0..segs.len().min(3) {
            if k > 0 && next(k).is_none() {
                break;
            }
            joined.push_str(&segs[k].text);
            joined.push(' ');
            let whole = squash(&joined);
            let bare = NUMBERED.captures(joined.trim()).map(|c| squash(&c[3]));
            let level = self.look.outline.get(&whole).or_else(|| self.look.outline.get(bare.as_ref()?));
            if let Some(level) = level.filter(|_| !whole.is_empty()) {
                let plain = l.size < 1.04 * body && s.share(style::BOLD) < 0.5 && l.size > 0.96 * body && s.share(style::ITALIC) < 0.5;
                // The same words can stand in a sentence.
                if !plain || bare.is_some() || gap > 1.3 * l.size {
                    let depth = NUMBERED.captures(joined.trim()).map(|c| (2 + c[1].matches('.').count() as u8).min(4));
                    return Some((k + 1, depth.unwrap_or(*level)));
                }
            }
        }
        if self.refs && !is_named(&s.text) && !s.text.to_lowercase().starts_with("appendix") && !NUMBERED.is_match(&s.text) {
            return None;
        }
        let words = s.words();
        let ends = s.text.trim_end().ends_with(['.', ',', ';']);
        if words > 16 || s.text.chars().count() > 120 || l.size < 0.93 * body || l.runs().len() > 3 {
            return None;
        }
        let letters = s.text.chars().filter(|c| c.is_alphabetic()).count();
        if letters < 3 || s.share(style::MATH) > 0.4 {
            return None;
        }
        let bold = s.share(style::BOLD) > 0.85 && !self.look.bold_body;
        let large = l.size > 1.07 * body;
        // "Inference without gaze We…": the paragraph begins on the same line.
        if !large && l.glyphs[0].style & style::BOLD != 0 && l.glyphs.last().is_some_and(|g| g.style & style::BOLD == 0) && run_in(s) > 0 {
            return None;
        }
        let number = NUMBERED.captures(&s.text);
        let name = number.as_ref().map_or(s.text.as_str(), |c| c.get(3).map_or("", |m| m.as_str()));
        let capital = name.starts_with(|c: char| c.is_uppercase() || c.is_ascii_digit());
        let upper = letters >= 4 && name.chars().filter(|c| c.is_alphabetic()).all(char::is_uppercase);
        let italic = s.share(style::ITALIC) > 0.85;
        let named = is_named(name);
        let stands_out = bold || large;
        let apart = gap > 1.15 * l.size;
        let yes = capital
            && !(ends && !named)
            && apart
            && (named && (stands_out || upper || words <= 3 && number.is_some() || gap > 1.4 * l.size)
                || number.is_some() && (stands_out || upper || italic)
                || stands_out && s.area.width() > 0. && !name.contains(['@', '=']) && words >= 1);
        if !yes || self.refs && !(stands_out && (named || number.is_some() || s.text.to_lowercase().starts_with("appendix"))) {
            return None;
        }
        let alike = |n: &Seg| {
            (n.line.size - l.size).abs() < 0.04 * l.size
                && if bold { n.share(style::BOLD) > 0.85 } else { large }
                && !NUMBERED.is_match(&n.text)
        };
        let n = 1 + (1..segs.len().min(3)).take_while(|k| next(*k).is_some_and(alike)).count();
        // Bold text that goes on for lines is an emphasised paragraph.
        if n == 3 && next(3).is_some_and(alike) {
            return None;
        }
        let all = segs[..n].iter().map(|s| s.text.as_str()).collect::<Vec<_>>().join(" ");
        if number.is_none() && !named && (all.split(' ').count() > 14 || all.ends_with('.')) {
            return None;
        }
        let level = match number.as_ref().map(|c| c[1].matches('.').count()) {
            Some(d) if upper && !large && !bold && d == 0 => 2,
            Some(0) if italic && !bold => 3,
            Some(d) => (2 + d as u8).min(4),
            None if named || l.size > 1.15 * body => 2,
            None => 3,
        };
        Some((n, level))
    }

    fn equation(&mut self, page: usize, segs: &[Seg], tall: Option<Area>) -> Item {
        let mut number = None;
        let mut rows = Vec::new();
        for s in segs {
            let l = &s.line;
            let end = match equation_number(l) {
                Some((n, at)) => {
                    number = Some(n);
                    at
                }
                None => l.glyphs.len(),
            };
            let only = s.text.trim();
            if let Some(n) = only.strip_prefix('(').and_then(|t| t.strip_suffix(')')).filter(|t| t.len() <= 5 && !t.is_empty()) {
                number = Some(n.to_string());
                continue;
            }
            let tex = line_tex(&l.glyphs[..end], l);
            if !tex.trim().is_empty() {
                rows.push(tex.trim().to_string());
            }
        }
        let mut tex = rows.join(" \\quad ");
        if let Some(n) = number {
            tex = format!("{tex} \\tag{{{n}}}");
        }
        Item::Equation { tex, crop: tall.map(|area| Crop { page, area }) }
    }
}

/// How many glyphs of a paragraph's first line are its name, set in bold or italics.
fn run_in(s: &Seg) -> usize {
    let g = &s.line.glyphs;
    let named = |bit: u8| {
        let has = |g: &Glyph| g.style & bit != 0;
        let n = g.iter().take_while(|g| has(g)).count();
        let text = |g: &[Glyph]| {
            let words = words(g, s.line.size);
            words.iter().map(|w| w.iter().map(|g| g.text.as_str()).collect::<String>()).collect::<Vec<_>>().join(" ")
        };
        let (name, after) = (text(&g[..n]), text(&g[n..]));
        let count = name.split(' ').count();
        let title = |t: &str| t.starts_with(char::is_uppercase);
        // Without a full stop, a new sentence has to follow.
        let ends = name.ends_with(['.', ':', '?']) || bit == style::BOLD && count >= 2 && title(&after) && title(&name);
        let starts = title(&name) || NUMBERED.is_match(&name);
        let rest = g.len() > n + 1 && g[n..].iter().filter(|g| has(g)).count() * 5 < g.len() - n;
        let fits = (4..=80).contains(&name.len()) && count <= 10 && (bit == style::BOLD || count >= 2);
        (fits && ends && starts && rest && !CAPTION.is_match(&name)).then_some(n)
    };
    named(style::BOLD).or_else(|| named(style::ITALIC)).unwrap_or(0)
}

fn left_most(segs: &[&Seg]) -> f64 {
    segs.iter().map(|s| s.area.x0).fold(f64::MAX, f64::min)
}

/// The left edge most lines of a column share.
fn margin(segs: &[&Seg]) -> f64 {
    let mut count: HashMap<i64, usize> = HashMap::new();
    for s in segs {
        *count.entry(s.area.x0.round() as i64).or_default() += 1;
    }
    count.into_iter().max_by_key(|(x, n)| (*n, -*x)).map_or(0., |(x, _)| x as f64)
}

/// A page's pieces in the order they are read: full-width stretches from top to bottom, and
/// between them the left column before the right one.
fn reading_order(segs: Vec<Seg>) -> Vec<Vec<Seg>> {
    let mut out: Vec<Vec<Seg>> = Vec::new();
    let (mut full, mut left, mut right): (Vec<Seg>, Vec<Seg>, Vec<Seg>) = Default::default();
    for s in segs {
        match s.region {
            Region::Full => {
                // A wide figure at the top or bottom of a page doesn't interrupt the columns.
                out.extend([std::mem::take(&mut left), std::mem::take(&mut right)]);
                full.push(s);
            }
            r => {
                out.push(std::mem::take(&mut full));
                if r == Region::Left { left.push(s) } else { right.push(s) }
            }
        }
    }
    out.extend([full, left, right]);
    out.retain(|c| !c.is_empty());
    out
}

/// Size of the title on the first page: clearly larger than the body text, in the top half.
fn title_size(segs: &[Seg], body: f64) -> Option<f64> {
    let text: Vec<&Seg> = segs.iter().filter(|s| s.float.is_none()).collect();
    let bottom = text.iter().map(|s| s.line.y).fold(0., f64::max);
    // "ARTICLE", "LETTER": a journal's name for the kind of paper.
    let kind = |s: &Seg| s.text.trim().chars().all(char::is_uppercase) && matches!(s.text.trim(), "ARTICLE" | "ARTICLES" | "LETTER" | "LETTERS" | "RESEARCH" | "REVIEW" | "REPORT" | "PERSPECTIVE");
    let top: Vec<&&Seg> = text.iter().filter(|s| s.line.y < bottom / 2. && !kind(s) && s.text.chars().filter(|c| c.is_alphabetic()).count() >= 3).collect();
    let size = top.iter().map(|s| s.line.size).fold(0., f64::max);
    let n = top.iter().filter(|s| (s.line.size - size).abs() < 0.05 * size).count();
    (size > 1.15 * body && (1..=5).contains(&n)).then_some(size)
}

/// Finds display equations: stretches of lines that are mathematics rather than prose, set in
/// from the margin or numbered. Gives the first line's index, the number of lines, and the area
/// to show as a picture when one line of TeX can't hold it.
fn equations(segs: &[Seg], graphics: &[Graphic], left: f64, right: f64, body: f64) -> HashMap<usize, (usize, Option<Area>)> {
    let numbered = |s: &Seg| equation_number(&s.line).is_some();
    let only_number = |s: &Seg| {
        let t = s.text.trim();
        t.starts_with('(') && t.ends_with(')') && (3..=7).contains(&t.len()) && t.chars().any(|c| c.is_ascii_digit()) && s.area.x1 > right - body
    };
    let math = |s: &Seg| {
        let n = s.line.glyphs.iter().filter(|g| is_math(g)).count();
        n * 100 / s.line.glyphs.len().max(1)
    };
    let core = |s: &Seg| {
        s.float.is_none()
            && (numbered(s)
                || math(s) >= 25
                    && s.prose_words() <= 2
                    && s.area.x0 - left > 0.9 * body
                    && s.line.glyphs.len() >= 3
                    && s.line.size > 0.85 * body)
    };
    // Limits, numerators and other pieces that belong to an equation next to them.
    let part = |s: &Seg| {
        s.float.is_none() && (only_number(s) || s.prose_words() <= 1 && s.area.x0 - left > 0.9 * body && s.words() <= 14 && !BULLET.is_match(&s.text))
    };
    let mut out = HashMap::new();
    let mut i = 0;
    while i < segs.len() {
        let mut j = i;
        let mut cores = 0;
        while j < segs.len() && (core(&segs[j]) || part(&segs[j])) && (j == i || segs[j].line.y - segs[j - 1].line.y < 2.4 * body) {
            cores += usize::from(core(&segs[j]));
            j += 1;
        }
        // Pieces before the first or after the last real line only count when they touch it.
        while j > i && !core(&segs[j - 1]) && !only_number(&segs[j - 1]) && (j - i < 2 || segs[j - 1].line.y - segs[j - 2].line.y > 1.6 * body) {
            j -= 1;
        }
        if cores == 0 || j == i {
            i = j.max(i + 1);
            continue;
        }
        let group = &segs[i..j];
        let mut a = Area::NONE;
        group.iter().for_each(|s| a.add(s.area));
        let lines = group.iter().filter(|s| !only_number(s)).count();
        let rule = graphics.iter().any(|g| g.kind == GraphicKind::Rule && a.holds(area(g).mid(), 1.));
        let tall_glyph = group.iter().flat_map(|s| &s.line.glyphs).any(|g| {
            g.text.contains('\u{FFFD}') || g.size > 1.3 * body || g.style & style::MATH != 0 && matches!(g.text.as_str(), "∑" | "∏" | "∫" | "√" | "⎧" | "⎨" | "⎩" | "⎡" | "⎣")
        });
        let tall = lines > 1 || rule || tall_glyph;
        // Tall delimiters and limits reach past the lines' own boxes.
        let pad = 0.55 * body;
        // A row of the equation that stayed outside the group must not cut it.
        let row = |s: &Seg| s.float.is_none() && s.prose_words() < 2;
        let over = i.checked_sub(1).filter(|k| !row(&segs[*k])).map_or(f64::MIN, |k| segs[k].area.y1.max(segs[k].line.y + 0.24 * segs[k].line.size));
        let under = segs.get(j).filter(|n| !row(n)).map_or(f64::MAX, |n| if n.float.is_some() { n.area.y0 } else { n.line.y - 0.76 * n.line.size });
        let area = Area {
            x0: a.x0 - 4.,
            y0: (a.y0 - pad).max(over).min(a.y0),
            x1: a.x1 + 4.,
            y1: (a.y1 + pad).min(under).max(a.y1),
        };
        out.insert(i, (j - i, tall.then_some(area)));
        i = j;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Letters set one after another, as a PDF places them.
    fn word(x: f64, y: f64, size: f64, s: &str) -> Vec<Glyph> {
        let w = 0.5 * size;
        s.chars()
            .enumerate()
            .filter(|(_, c)| *c != ' ')
            .map(|(i, c)| Glyph::new(x + i as f64 * w, y, size, &c.to_string()))
            .collect()
    }

    fn page(glyphs: Vec<Glyph>, graphics: Vec<Graphic>) -> Page {
        Page { width: 600., height: 800., glyphs, graphics }
    }

    fn read(p: Page) -> (Vec<Item>, Builder) {
        let mut b = Builder::default();
        let got = items(vec![p], &[], &mut b);
        (got, b)
    }

    fn drawn(kind: GraphicKind, x0: f64, y0: f64, x1: f64, y1: f64) -> Graphic {
        Graphic { kind, x0, y0, x1, y1, form: 0 }
    }

    const PROSE: &str = "the method reads every page and keeps the words in order so that";

    #[test]
    fn a_figure_is_cut_out_with_its_caption_and_the_paragraph_goes_on() {
        let mut g = Vec::new();
        for k in 0..6 {
            g.extend(word(70., 100. + 12. * k as f64, 10., PROSE));
        }
        g.extend(word(200., 260., 8., "axis label"));
        g.extend(word(70., 330., 10., "Figure 1: The method at work."));
        for k in 0..6 {
            g.extend(word(70., 370. + 12. * k as f64, 10., PROSE));
        }
        let (got, _) = read(page(g, vec![drawn(GraphicKind::Image, 100., 190., 380., 300.)]));
        let figures: Vec<_> = got.iter().filter_map(|i| match i {
            Item::Figure { crop, caption } => Some((crop.area, caption.join(" "))),
            _ => None,
        }).collect();
        assert_eq!(figures.len(), 1, "{got:?}");
        assert_eq!(figures[0].1, "Figure 1: The method at work.");
        assert!(figures[0].0.y0 < 191. && figures[0].0.y1 > 299. && figures[0].0.y1 < 325.);
        let paras: Vec<_> = got.iter().filter_map(|i| match i { Item::Para(l) => Some(l.len()), _ => None }).collect();
        assert_eq!(paras, vec![12], "the text around the figure is one paragraph: {got:?}");
    }

    #[test]
    fn aligned_rows_under_a_caption_become_a_table() {
        let rows = [["Model", "BLEU", "Cost"], ["Baseline", "25.1", "12.0"], ["Small", "26.4", "3.3"], ["Large", "28.4", "23.0"]];
        let mut g = word(70., 80., 9., "Table 1: Scores.");
        for (k, row) in rows.iter().enumerate() {
            for (c, cell) in row.iter().enumerate() {
                g.extend(word(70. + c as f64 * 80., 100. + k as f64 * 11., 9., cell));
            }
        }
        let (got, _) = read(page(g, vec![drawn(GraphicKind::Rule, 70., 90., 260., 90.5), drawn(GraphicKind::Rule, 70., 138., 260., 138.5)]));
        let table = got.iter().find_map(|i| match i { Item::Table { rows, .. } => Some(rows.clone()), _ => None });
        let want: Vec<Vec<String>> = rows.iter().map(|r| r.iter().map(|s| s.to_string()).collect()).collect();
        assert_eq!(table, Some(want), "{got:?}");
    }

    /// Text at the left of a figure whose caption has a height of its own, between two lines of that text.
    #[test]
    fn text_beside_a_figure_stays_out_of_it() {
        let side = "the method reads every page and keeps";
        let mut g = Vec::new();
        for k in 0..8 {
            g.extend(word(70., 60. + 12. * k as f64, 10., &format!("{PROSE} it goes on there")));
        }
        for k in 0..20 {
            g.extend(word(70., 170. + 12. * k as f64, 10., side));
        }
        g.extend(word(330., 376., 9., "Figure 4: The method while it thinks."));
        for k in 0..6 {
            g.extend(word(70., 410. + 12. * k as f64, 10., &format!("{PROSE} it goes on there")));
        }
        let drawing = || vec![drawn(GraphicKind::Image, 290., 170., 540., 360.)];
        let (got, _) = read(page(g.clone(), drawing()));
        let figure = got.iter().find_map(|i| match i { Item::Figure { crop, .. } => Some(crop.area), _ => None }).unwrap();
        assert!(figure.x0 > 270. && figure.y0 < 175. && figure.y1 > 355., "{figure:?}");
        let lines: usize = got.iter().map(|i| match i { Item::Para(l) => l.iter().filter(|l| l.trim_end() == side).count(), _ => 0 }).sum();
        assert_eq!(lines, 20, "{got:?}");
        let found = areas(vec![page(g, drawing())], &[]);
        assert_eq!((found.len(), found[0].floats.len()), (1, 1));
        assert!(found[0].floats[0].caption.starts_with("Figure 4:"));
        assert!(found[0].floats[0].rect[0] > 270. && found[0].floats[0].rect[3] > 620., "{found:?}");
        assert!(found[0].text.len() >= 15);
    }

    /// Two tables, each over its caption: the first caption is as near to the second table as to its own.
    #[test]
    fn stacked_tables_go_with_their_own_captions() {
        let table = |g: &mut Vec<Glyph>, d: &mut Vec<Graphic>, y: f64, rows: [&str; 3]| {
            for (k, row) in rows.iter().enumerate() {
                for c in 0..3 {
                    g.extend(word(100. + c as f64 * 90., y + 12. + k as f64 * 11., 9., row));
                }
            }
            for at in [y, y + 46.] {
                d.push(drawn(GraphicKind::Rule, 100., at, 340., at + 0.5));
            }
        };
        let alone = || {
            let (mut g, mut d) = (Vec::new(), Vec::new());
            table(&mut g, &mut d, 100., ["Alone", "11.1", "12.2"]);
            g.extend(word(100., 165., 9., "Table 1: One table by itself."));
            for k in 0..6 {
                g.extend(word(70., 260. + 12. * k as f64, 10., PROSE));
            }
            page(g, d)
        };
        let (mut g, mut d) = (Vec::new(), Vec::new());
        table(&mut g, &mut d, 100., ["First", "31.1", "32.2"]);
        g.extend(word(100., 168., 9., "Table 3: The first of them."));
        table(&mut g, &mut d, 176., ["Second", "41.1", "42.2"]);
        g.extend(word(100., 241., 9., "Table 4: The second of them."));
        for k in 0..6 {
            g.extend(word(70., 300. + 12. * k as f64, 10., PROSE));
        }
        let found = areas(vec![alone(), alone(), page(g, d)], &[]);
        let last = &found.last().unwrap().floats;
        let of = |n: &str| last.iter().find(|f| f.caption.starts_with(n)).unwrap_or_else(|| panic!("{n}: {last:?}")).rect;
        assert!(of("Table 3")[3] > 690. && of("Table 3")[1] > 640., "{last:?}");
        assert!(of("Table 4")[3] < 640., "{last:?}");
    }

    #[test]
    fn a_fraction_is_kept_as_a_picture_with_its_number() {
        let mut g = Vec::new();
        for k in 0..4 {
            g.extend(word(70., 60. + 12. * k as f64, 10., PROSE));
        }
        g.extend(word(170., 121., 10., "|E|"));
        g.extend(word(110., 128., 10., "ER(q) ="));
        g.extend(word(360., 128., 10., "(4)"));
        g.extend(word(170., 135., 10., "|T|"));
        for k in 0..4 {
            g.extend(word(70., 160. + 12. * k as f64, 10., PROSE));
        }
        let (got, _) = read(page(g, vec![drawn(GraphicKind::Rule, 168., 124.5, 188., 125.)]));
        let eq = got.iter().find_map(|i| match i { Item::Equation { tex, crop } => Some((tex.clone(), *crop)), _ => None });
        let (tex, crop) = eq.expect("an equation");
        assert!(tex.ends_with("\\tag{4}"), "{tex}");
        let a = crop.expect("a picture").area;
        assert!(a.y0 < 113. && a.y1 > 135. && a.y0 > 97. && a.y1 < 160., "{a:?}");
    }

    #[test]
    fn two_columns_are_read_one_after_the_other() {
        let mut g = Vec::new();
        for k in 0..12 {
            let y = 100. + 12. * k as f64;
            g.extend(word(60., y, 10., &format!("left column line number {k:02} goes on")));
            g.extend(word(320., y, 10., &format!("right column line number {k:02} goes on")));
        }
        let (got, _) = read(page(g, Vec::new()));
        let text = got.iter().filter_map(|i| match i { Item::Para(l) => Some(l.join(" ")), _ => None }).collect::<Vec<_>>().join(" ");
        assert!(text.find("left column line number 11").unwrap() < text.find("right column line number 00").unwrap(), "{text}");
    }

    #[test]
    fn a_bold_name_in_front_of_a_paragraph_is_a_heading() {
        let mut g = Vec::new();
        for k in 0..5 {
            g.extend(word(70., 60. + 12. * k as f64, 10., PROSE));
        }
        let mut name = word(70., 140., 10., "Training details.");
        name.iter_mut().for_each(|g| g.style = style::BOLD);
        g.extend(name);
        g.extend(word(165., 140., 10., "We train the model for ten days on one machine"));
        g.extend(word(70., 152., 10., PROSE));
        let (got, _) = read(page(g, Vec::new()));
        assert!(got.contains(&Item::Heading(4, vec!["Training details".into()])), "{got:?}");
    }
}
