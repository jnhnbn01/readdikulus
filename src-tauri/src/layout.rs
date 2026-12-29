//! Reads where each glyph of a PDF sits and rebuilds lines in reading order.
//!
//! Plain text extraction loses the page geometry, which breaks review preprints: the line
//! numbers in both margins end up inside sentences, the two columns run together, tables
//! become strings of numbers and subscripts sit on the baseline (`x0`, `Wqk`). This
//! module keeps the positions, so it can:
//! - drop margin line numbers (a column of short numbers outside the text body),
//! - read a two-column page column by column,
//! - write sub- and superscripts as TeX (`x_{0}`) for the reader's KaTeX,
//! - turn aligned rows into a table, a line ending in `(n)` into a display equation and
//!   numbered pseudocode into a code block.
//!
//! The result is a list of [`Item`]s that `pdf::assemble` turns into blocks.

use crate::model::Builder;
use regex::Regex;
use std::collections::HashMap;
use std::sync::LazyLock;

#[derive(Clone, Debug, PartialEq)]
pub struct Glyph {
    pub x: f64,
    /// Baseline, measured down from the top of the page.
    pub y: f64,
    pub end: f64,
    pub size: f64,
    pub text: String,
    /// A combining accent drawn over this glyph (`ˆ` over `a`).
    pub accent: Option<char>,
    /// Position in the page's content stream.
    pub seq: usize,
    /// The PDF drew a space right after this glyph.
    pub space_after: bool,
    /// What the font looks like (see [`style`]).
    pub style: u8,
    /// The placed drawing this glyph is part of, 0 for the page's own text.
    pub form: u16,
}

/// Font traits a [`Glyph`] can have.
pub mod style {
    pub const BOLD: u8 = 1;
    pub const ITALIC: u8 = 2;
    pub const MATH: u8 = 4;
    pub const MONO: u8 = 8;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GraphicKind {
    Image,
    /// A drawing placed on the page as one object, usually a whole figure.
    Form,
    Drawing,
    /// A filled area: a bar of a chart, or the background of a box of text.
    Fill,
    /// A thin horizontal line.
    Rule,
    /// Turned text.
    Label,
}

/// Something drawn on a page that isn't text. `y` runs down from the top, like [`Glyph::y`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Graphic {
    pub kind: GraphicKind,
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
    pub form: u16,
}

impl Glyph {
    #[cfg(test)]
    pub fn new(x: f64, y: f64, size: f64, text: &str) -> Self {
        let width = 0.5 * size * text.chars().count() as f64;
        Glyph {
            x,
            y,
            end: x + width,
            size,
            text: text.to_string(),
            accent: None,
            seq: 0,
            space_after: false,
            style: 0,
            form: 0,
        }
    }
}

/// One page: its size and every glyph on it.
#[derive(Clone, Debug, Default)]
pub struct Page {
    pub width: f64,
    pub height: f64,
    pub glyphs: Vec<Glyph>,
    pub graphics: Vec<Graphic>,
}

/// Glyphs that share a baseline, left to right.
#[derive(Clone, Debug)]
pub struct Line {
    pub y: f64,
    pub size: f64,
    pub glyphs: Vec<Glyph>,
}

impl Line {
    pub fn new(glyphs: Vec<Glyph>) -> Self {
        // The base size is the largest size that holds a third of the glyphs: scripts can
        // outnumber the base letters (`A_{core}`) but are never larger. The baseline is where
        // the base-size glyphs sit.
        let mut sizes: HashMap<i64, usize> = HashMap::new();
        for g in &glyphs {
            *sizes.entry((g.size * 10.).round() as i64).or_default() += 1;
        }
        let common = sizes
            .iter()
            .max_by_key(|(k, n)| (**n, **k))
            .map_or(100, |(k, _)| *k);
        let key = sizes
            .iter()
            .filter(|(_, n)| **n * 3 >= glyphs.len())
            .map(|(k, _)| *k)
            .max()
            .unwrap_or(common);
        let mut ys: Vec<f64> = glyphs
            .iter()
            .filter(|g| (g.size * 10.).round() as i64 == key)
            .map(|g| g.y)
            .collect();
        ys.sort_by(f64::total_cmp);
        Line {
            y: ys.get(ys.len() / 2).copied().unwrap_or(0.),
            size: key as f64 / 10.,
            glyphs,
        }
    }
    pub fn x0(&self) -> f64 {
        self.glyphs.iter().map(|g| g.x).fold(f64::MAX, f64::min)
    }
    pub fn x1(&self) -> f64 {
        self.glyphs.iter().map(|g| g.end).fold(0., f64::max)
    }
    /// Index ranges of glyph groups separated by wide gaps (table cells, margin numbers).
    pub fn runs(&self) -> Vec<std::ops::Range<usize>> {
        let mut out = Vec::new();
        let mut start = 0;
        for i in 1..self.glyphs.len() {
            let reach = self.glyphs[..i].iter().map(|g| g.end).fold(0., f64::max);
            if self.glyphs[i].x - reach > 0.8 * self.size {
                out.push(start..i);
                start = i;
            }
        }
        if !self.glyphs.is_empty() {
            out.push(start..self.glyphs.len());
        }
        out
    }
    /// Whether text of this line runs over the x position `gx`.
    pub fn crosses(&self, gx: f64) -> bool {
        self.runs().into_iter().any(|r| {
            let x0 = self.glyphs[r.start].x;
            let x1 = self.glyphs[r].iter().map(|g| g.end).fold(0., f64::max);
            x0 < gx - 2. && gx + 2. < x1
        })
    }
    pub fn plain(&self, r: std::ops::Range<usize>) -> String {
        words(&self.glyphs[r], self.size)
            .iter()
            .map(|w| w.iter().map(|g| g.text.as_str()).collect::<String>())
            .collect::<Vec<_>>()
            .join(" ")
    }
}

/// Groups glyphs into lines by baseline. Sub- and superscripts stay with their line.
pub fn lines(mut glyphs: Vec<Glyph>) -> Vec<Line> {
    glyphs.sort_by(|a, b| a.y.total_cmp(&b.y));
    let mut groups: Vec<(f64, f64, Vec<Glyph>)> = Vec::new();
    for g in glyphs {
        if let Some((y, size, members)) = groups.last_mut() {
            if (g.y - *y).abs() <= 0.45 * size.max(g.size) {
                if g.size > *size + 0.01 {
                    *size = g.size;
                    *y = g.y;
                }
                members.push(g);
                continue;
            }
        }
        groups.push((g.y, g.size, vec![g]));
    }
    let mut out: Vec<Line> = groups
        .into_iter()
        .flat_map(|(_, _, members)| untangle(members))
        .map(Line::new)
        .flat_map(split_small_runs)
        .collect();
    out.sort_by(|a, b| a.y.total_cmp(&b.y));
    merge_scripts(&mut out);
    for l in &mut out {
        l.glyphs.sort_by(|a, b| a.x.total_cmp(&b.x));
        attach_accents(&mut l.glyphs);
        unstack_scripts(l);
    }
    out
}

/// Puts a superscript and the subscript under it one after the other: sorted by x alone, their
/// letters alternate.
fn unstack_scripts(l: &mut Line) {
    let (y, size) = (l.y, l.size);
    let small = |g: &Glyph| g.size < 0.82 * size && (g.y - y).abs() > 0.06 * size;
    let mut i = 0;
    while i < l.glyphs.len() {
        let mut j = i;
        while j < l.glyphs.len() && small(&l.glyphs[j]) {
            j += 1;
        }
        if j > i + 1 {
            let run = &mut l.glyphs[i..j];
            let stacked = run.iter().any(|a| {
                a.y < y && run.iter().any(|b| b.y > y && a.end.min(b.end) - a.x.max(b.x) > 0.2 * a.size)
            });
            if stacked {
                run.sort_by_key(|g| g.y > y);
            }
        }
        i = j.max(i + 1);
    }
}

/// Splits a baseline group whose glyphs overlap: labels of a figure drawn across body text
/// share its baseline, and sorting both by x would interleave their letters. Glyphs are cut
/// into the pieces the PDF drew in one go (a jump back to the left starts a new piece); the
/// biggest pieces that don't overlap each other stay together, the rest form lines of their own.
fn untangle(mut glyphs: Vec<Glyph>) -> Vec<Vec<Glyph>> {
    glyphs.sort_by_key(|g| g.seq);
    let mut pieces: Vec<Vec<Glyph>> = Vec::new();
    for g in glyphs {
        match pieces.last_mut() {
            Some(p)
                if p.last()
                    .is_some_and(|l| g.x >= l.x - 0.3 * l.size && g.seq == l.seq + 1) =>
            {
                p.push(g)
            }
            _ => pieces.push(vec![g]),
        }
    }
    if pieces.len() == 1 {
        return pieces;
    }
    let span = |p: &[Glyph]| {
        (
            p.iter().map(|g| g.x).fold(f64::MAX, f64::min),
            p.iter().map(|g| g.end).fold(f64::MIN, f64::max),
        )
    };
    let overlaps = |a: &[Glyph], b: &[Glyph]| {
        a.iter().any(|x| {
            b.iter().any(|y| {
                let o = x.end.min(y.end) - x.x.max(y.x);
                o > 0.3 * x.size.min(y.size) && ((x.y - y.y).abs() < 0.6 * x.size.min(y.size) || x.size.max(y.size) > 1.15 * x.size.min(y.size))
            })
        })
    };
    pieces.sort_by_key(|p| std::cmp::Reverse(p.len()));
    let size = |p: &[Glyph]| p.iter().map(|g| g.size).fold(0., f64::max);
    let base = |p: &[Glyph]| {
        let s = size(p);
        p.iter()
            .filter(|g| g.size == s)
            .map(|g| g.y)
            .next()
            .unwrap_or(0.)
    };
    let mut lines: Vec<Vec<Glyph>> = Vec::new();
    for p in pieces {
        // An accent always sits over a letter of some line.
        let accent = p.len() == 1 && accent_of(&p[0]).is_some();
        let (x0, x1) = span(&p);
        // Text of another size on the same baseline is a label, not a script.
        let other_size = |l: &[Glyph]| {
            let (a, b) = (size(l), size(&p));
            b > 1.1 * a || (a > 1.1 * b && (base(&p) - base(l)).abs() < 0.08 * a)
        };
        let home = lines.iter().position(|l| {
            accent && {
                let (a, b) = span(l);
                a <= x1 && x0 <= b
            } || (!overlaps(l, &p) && !other_size(l))
        });
        match home {
            Some(i) => lines[i].extend(p),
            None => lines.push(p),
        }
    }
    lines
}

/// Takes runs of only small glyphs out of a line: plot labels that share a baseline with a
/// caption. Scripts stay, since they touch the letters they belong to.
fn split_small_runs(mut line: Line) -> Vec<Line> {
    line.glyphs.sort_by(|a, b| a.x.total_cmp(&b.x));
    let runs = line.runs();
    if runs.len() < 2 {
        return vec![line];
    }
    let small = |r: &std::ops::Range<usize>| {
        line.glyphs[r.clone()]
            .iter()
            .all(|g| g.size < 0.85 * line.size)
    };
    if !runs.iter().any(small) || runs.iter().all(small) {
        return vec![line];
    }
    let (mut keep, mut rest) = (Vec::new(), Vec::new());
    for r in &runs {
        let part = line.glyphs[r.clone()].to_vec();
        if small(r) {
            rest.push(Line::new(part));
        } else {
            keep.extend(part);
        }
    }
    let mut out = vec![Line::new(keep)];
    out.extend(rest);
    out
}

/// Folds a line of only small glyphs into the larger line right above or below it, when it
/// sits within that line's span: scripts that fell out of their line (`X_B` drawn lower than
/// usual, limits under a big operator).
fn merge_scripts(lines: &mut Vec<Line>) {
    let mut i = 0;
    while i < lines.len() {
        let small = lines[i].glyphs.iter().map(|g| g.size).fold(0., f64::max);
        // A lone big operator (`⋃`, `∑`) is drawn off the baseline too.
        let symbols = lines[i].glyphs.len() <= 3
            && lines[i]
                .glyphs
                .iter()
                .all(|g| !g.text.chars().any(char::is_alphanumeric));
        let (x0, x1) = (lines[i].x0(), lines[i].x1());
        let fits = |j: usize, lines: &Vec<Line>| {
            let n = &lines[j];
            // Scripts sit beside the letters of their line, never on top of them (two margin
            // numbers of neighbouring lines would).
            // A subscript right below a superscript is fine.
            let clash = lines[i].glyphs.iter().any(|a| {
                n.glyphs.iter().any(|b| {
                    a.end.min(b.end) - a.x.max(b.x) > 0.3 * a.size.min(b.size)
                        && ((a.y - b.y).abs() < 0.6 * a.size.min(b.size) || b.size > 1.15 * a.size)
                })
            });
            // ...and right next to them.
            let touches = lines[i].glyphs.iter().any(|a| {
                n.glyphs
                    .iter()
                    .any(|b| (a.x - b.end).abs().min((b.x - a.end).abs()) < 0.6 * n.size)
            });
            (small < 0.85 * n.size || symbols)
                && !clash
                && touches
                && n.glyphs.len() > lines[i].glyphs.len()
                && (n.y - lines[i].y).abs() < if symbols { 1.0 } else { 0.75 } * n.size.max(small)
                && x0 >= n.x0() - n.size
                && x1 <= n.x1() + n.size
        };
        let near = |j: usize| (lines[j].y - lines[i].y).abs();
        let below = (i + 1 < lines.len()).then_some(i + 1);
        let target = if symbols && below.is_some_and(|j| fits(j, lines)) {
            // A big operator's glyph hangs from the top of its line.
            below
        } else {
            [i.checked_sub(1), below]
                .into_iter()
                .flatten()
                .filter(|&j| fits(j, lines))
                .min_by(|&a, &b| near(a).total_cmp(&near(b)))
        };
        match target {
            Some(j) => {
                let moved = std::mem::take(&mut lines[i].glyphs);
                let mut glyphs = std::mem::take(&mut lines[j].glyphs);
                glyphs.extend(moved);
                lines[j] = Line::new(glyphs);
                lines.remove(i);
                i = i.saturating_sub(1);
            }
            None => i += 1,
        }
    }
}

const ACCENTS: &[(char, &str, char)] = &[
    ('\u{20D7}', "vec", '\u{20D7}'),
    ('ˆ', "hat", '\u{302}'),
    ('^', "hat", '\u{302}'),
    ('˜', "tilde", '\u{303}'),
    ('~', "tilde", '\u{303}'),
    ('¯', "bar", '\u{304}'),
    ('˙', "dot", '\u{307}'),
    ('¨', "ddot", '\u{308}'),
    ('´', "acute", '\u{301}'),
    ('`', "grave", '\u{300}'),
];

fn accent_of(g: &Glyph) -> Option<char> {
    let mut chars = g.text.chars();
    let c = chars.next()?;
    (chars.next().is_none() && ACCENTS.iter().any(|(a, ..)| *a == c)).then_some(c)
}

/// Folds an accent glyph drawn over its neighbour into that neighbour, and a slash drawn over
/// a relation into its negation (`∈` + `/` → `∉`).
fn attach_accents(glyphs: &mut Vec<Glyph>) {
    let mut k = 1;
    while k < glyphs.len() {
        let (a, b) = (&glyphs[k - 1], &glyphs[k]);
        let negated = match (a.text.as_str(), b.text.as_str()) {
            ("∈", "/") | ("/", "∈") => Some("∉"),
            ("=", "/") | ("/", "=") => Some("≠"),
            ("⊂", "/") | ("/", "⊂") => Some("⊄"),
            ("⊆", "/") | ("/", "⊆") => Some("⊈"),
            _ => None,
        };
        let overlap = a.end.min(b.end) - a.x.max(b.x);
        if let Some(n) = negated.filter(|_| overlap > 0.2 * a.size.min(b.size)) {
            let x = a.x.min(b.x);
            let end = a.end.max(b.end);
            glyphs[k - 1].text = n.to_string();
            glyphs[k - 1].x = x;
            glyphs[k - 1].end = end;
            glyphs.remove(k);
            continue;
        }
        k += 1;
    }
    let mut i = 0;
    while i < glyphs.len() {
        if let Some(a) = accent_of(&glyphs[i]) {
            let g = &glyphs[i];
            let slack = 0.05 * g.size;
            let target =
                if i > 0 && glyphs[i - 1].end > g.x + slack && glyphs[i - 1].accent.is_none() {
                    Some(i - 1)
                } else if i + 1 < glyphs.len()
                    && glyphs[i + 1].x < g.end - slack
                    && glyphs[i + 1].accent.is_none()
                {
                    Some(i + 1)
                } else {
                    None
                };
            if let Some(t) = target {
                glyphs[t].accent = Some(a);
                glyphs.remove(i);
                continue;
            }
        }
        i += 1;
    }
}

pub fn is_line_number(s: &str) -> bool {
    (1..=4).contains(&s.len()) && s.chars().all(|c| c.is_ascii_digit())
}

/// Drops the line numbers that review templates print in the margins: short numbers that line
/// up in a column outside every other piece of text on the page.
pub fn drop_line_numbers(lines: &mut Vec<Line>) {
    struct Cand {
        line: usize,
        range: std::ops::Range<usize>,
        left: bool,
        key: i64,
        x0: f64,
        x1: f64,
    }
    let mut cands = Vec::new();
    let mut body_min = f64::MAX;
    let mut body_max = f64::MIN;
    let mid = (lines.iter().map(Line::x0).fold(f64::MAX, f64::min)
        + lines.iter().map(Line::x1).fold(f64::MIN, f64::max))
        / 2.;
    for (i, l) in lines.iter().enumerate() {
        let runs = l.runs();
        for (k, r) in runs.iter().enumerate() {
            let text = l.plain(r.clone());
            let x = l.glyphs[r.start].x;
            // A number on a line of its own counts for the margin it sits in.
            let first = k == 0 && (runs.len() > 1 || x < mid);
            let last = k + 1 == runs.len() && (runs.len() > 1 || x >= mid);
            let x0 = l.glyphs[r.start].x;
            let x1 = l.glyphs[r.clone()].iter().map(|g| g.end).fold(0., f64::max);
            if is_line_number(&text) && (first || last) {
                cands.push(Cand {
                    line: i,
                    range: r.clone(),
                    left: first,
                    key: (if first { x0 } else { x1 } / 3.).round() as i64,
                    x0,
                    x1,
                });
            } else if text.chars().count() > 3 {
                // Short leftovers (a lone digit or mark) say nothing about where the body is.
                body_min = body_min.min(x0);
                body_max = body_max.max(x1);
            }
        }
    }
    let mut count: HashMap<(bool, i64), usize> = HashMap::new();
    for c in &cands {
        *count.entry((c.left, c.key)).or_default() += 1;
    }
    let mut drop: HashMap<usize, Vec<std::ops::Range<usize>>> = HashMap::new();
    for c in cands {
        let outside = if c.left {
            c.x1 <= body_min + 1.
        } else {
            c.x0 >= body_max - 1.
        };
        if count[&(c.left, c.key)] >= 5 && outside {
            drop.entry(c.line).or_default().push(c.range);
        }
    }
    for (i, ranges) in drop {
        let l = &mut lines[i];
        let keep: Vec<Glyph> = l
            .glyphs
            .iter()
            .enumerate()
            .filter(|(k, _)| !ranges.iter().any(|r| r.contains(k)))
            .map(|(_, g)| g.clone())
            .collect();
        *l = Line::new(keep);
    }
    lines.retain(|l| !l.glyphs.is_empty());
}

/// The x of the gap between two columns, when the page has two.
pub fn gutter(lines: &[Line], width: f64) -> Option<f64> {
    if lines.len() < 8 || width <= 0. {
        return None;
    }
    let (lo, hi) = ((width * 0.35) as usize, (width * 0.65) as usize);
    let mut cover = vec![0usize; hi.saturating_sub(lo) + 1];
    for l in lines {
        let mut hit = vec![false; cover.len()];
        for r in l.runs() {
            let x0 = l.glyphs[r.start].x;
            let x1 = l.glyphs[r].iter().map(|g| g.end).fold(0., f64::max);
            for (b, h) in hit.iter_mut().enumerate() {
                let x = (lo + b) as f64 + 0.5;
                if x0 <= x && x <= x1 {
                    *h = true;
                }
            }
        }
        for (c, h) in cover.iter_mut().zip(hit) {
            *c += usize::from(h);
        }
    }
    // The gutter is the widest run of positions crossed by the fewest lines (a full-width
    // title or figure may cross it).
    let min = cover.iter().copied().min().unwrap_or(0);
    if min > lines.len() / 4 {
        return None;
    }
    let limit = min + lines.len() / 40;
    let (mut best, mut cur) = ((0, 0), None::<usize>);
    for (b, c) in cover.iter().enumerate() {
        if *c <= limit {
            let s = *cur.get_or_insert(b);
            if b + 1 - s > best.1 - best.0 {
                best = (s, b + 1);
            }
        } else {
            cur = None;
        }
    }
    if best.1 - best.0 < 4 {
        return None;
    }
    let gx = lo as f64 + (best.0 + best.1) as f64 / 2.;
    let left = lines
        .iter()
        .filter(|l| l.x0() < gx && l.x1() < gx + 1.)
        .count()
        + lines
            .iter()
            .filter(|l| l.x0() < gx && l.glyphs.iter().any(|g| g.x > gx))
            .count();
    let right = lines.iter().filter(|l| l.x1() > gx).count();
    (left >= 3 && right >= 3).then_some(gx)
}

/// Where a line sits on the page.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Region {
    Full,
    Left,
    Right,
}

/// How far from its letter a script may sit, in ems. Further away it belongs to something else: a
/// fraction, or a symbol that couldn't be read.
const SCRIPT_GAP: f64 = 0.2;

/// Splits glyphs into words at visible gaps. A word that starts as a sub- or superscript
/// stays with the word right before it (`c` `i`→ one word).
pub fn words(glyphs: &[Glyph], size: f64) -> Vec<Vec<Glyph>> {
    let mut out: Vec<Vec<Glyph>> = Vec::new();
    let mut reach = f64::MIN;
    let mut spaced = false;
    for g in glyphs {
        // A slanted letter leans away from its scripts.
        let leans = out.last().and_then(|w| w.last()).is_some_and(|l| l.style & (style::ITALIC | style::MATH) != 0);
        let script = g.size < 0.82 * size && g.x - reach < if leans { 1.6 } else { 1. } * SCRIPT_GAP * size;
        // Word gaps scale with the glyph's own size (a small bold caption in a body line).
        let em = g.size.min(size);
        let gap = g.x - reach > 0.1 * em || (spaced && g.x >= reach - 0.05 * em);
        spaced = g.space_after;
        match out.last_mut() {
            Some(w) if !gap || script => w.push(g.clone()),
            _ => out.push(vec![g.clone()]),
        }
        reach = reach.max(g.end);
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Ev<'a> {
    Open(bool),
    Close,
    Char(&'a Glyph),
}

/// Walks a word glyph by glyph, opening a subscript (`true`) or superscript (`false`) where
/// the glyphs shrink and leave the baseline.
fn script_events(glyphs: &[Glyph], base_y: f64, base_size: f64) -> Vec<Ev<'_>> {
    let mut stack = vec![(base_y, base_size)];
    let mut out = Vec::new();
    for g in glyphs {
        loop {
            let (ty, ts) = *stack.last().unwrap();
            let shift = g.y - ty;
            // "about 100" is often written with a small raised `∼`, and the sign of a root hangs from its top.
            let level = stack.len() == 1 && matches!(g.text.as_str(), "∼" | "~" | "√");
            if g.size < 0.82 * ts && shift.abs() > 0.06 * ts && !level {
                stack.push((g.y, g.size));
                out.push(Ev::Open(shift > 0.));
                out.push(Ev::Char(g));
                break;
            }
            let same = (g.size - ts).abs() <= 0.12 * ts;
            if stack.len() > 1 && (g.size > 1.15 * ts || (same && shift.abs() > 0.25 * ts)) {
                stack.pop();
                out.push(Ev::Close);
                continue;
            }
            out.push(Ev::Char(g));
            break;
        }
    }
    for _ in 1..stack.len() {
        out.push(Ev::Close);
    }
    out
}

fn has_script(evs: &[Ev]) -> bool {
    evs.iter().any(|e| matches!(e, Ev::Open(_)))
}

/// The everyday letter for a Greek one from Unicode's math alphabets (`𝜋`), which KaTeX has no
/// shape for, and whether it is bold.
fn plain_greek(c: char) -> Option<(char, bool)> {
    const LAST: &str = "∂ϵϑϰϕϱϖ";
    let at = (c as u32).checked_sub(0x1D6A8).filter(|n| *n < 5 * 58)?;
    let letter = match at % 58 {
        17 => 'Θ',
        n @ 0..=24 => char::from_u32('Α' as u32 + n)?,
        25 => '∇',
        n @ 26..=50 => char::from_u32('α' as u32 + n - 26)?,
        n => LAST.chars().nth(n as usize - 51)?,
    };
    Some((letter, at / 58 != 1))
}

/// A character as KaTeX can draw it: a letter for a math-alphabet Greek one, and the common sign
/// for a look-alike. `None` when it is fine already.
pub(crate) fn drawable(c: char) -> Option<String> {
    if let Some((letter, bold)) = plain_greek(c) {
        return Some(if bold { format!("\\boldsymbol{{{letter}}}") } else { letter.to_string() });
    }
    let same = match c {
        '◦' => "∘",
        'µ' => "μ",
        '∆' => "Δ",
        '\u{2126}' => "Ω",
        '‖' => "∥",
        '⁎' => "*",
        '\u{FE00}'..='\u{FE0F}' => "",
        _ => return None,
    };
    Some(same.to_string())
}

fn tex_char(c: char, out: &mut String) {
    if let Some(s) = drawable(c) {
        out.push_str(&s);
        return;
    }
    match c {
        '\\' => out.push_str("\\backslash "),
        '{' | '}' | '$' | '&' | '#' | '%' | '_' => {
            out.push('\\');
            out.push(c);
        }
        '^' => out.push_str("\\hat{}"),
        '~' => out.push_str("\\sim "),
        '∗' => out.push('*'),
        c => out.push(c),
    }
}

/// A superscript right over a subscript with no letter before them is a fraction in the text.
/// Returns where the top and the bottom part end, for one that starts at `i`.
fn fraction(evs: &[Ev], i: usize) -> Option<(usize, usize)> {
    let free = match i.checked_sub(1).map(|k| evs[k]) {
        None => true,
        Some(Ev::Char(g)) => g.text.chars().all(|c| "([|=+−-–·×/,<>≤≥".contains(c)),
        Some(_) => false,
    };
    let end = |from: usize| {
        let mut depth = 0;
        evs[from..].iter().position(|e| {
            depth += match e {
                Ev::Open(_) => 1,
                Ev::Close => -1,
                Ev::Char(_) => 0,
            };
            depth == 0
        })
    };
    if !free || !matches!(evs[i], Ev::Open(false)) {
        return None;
    }
    let top = i + end(i)?;
    if !matches!(evs.get(top + 1), Some(Ev::Open(true))) {
        return None;
    }
    let bottom = top + 1 + end(top + 1)?;
    (top > i + 1 && bottom > top + 2).then_some((top, bottom))
}

/// TeX for a run of events. Runs of two or more letters are set upright (`\mathrm{softmax}`).
fn tex(evs: &[Ev]) -> String {
    let mut out = String::new();
    let mut letters = String::new();
    let flush = |letters: &mut String, out: &mut String| {
        if letters.chars().count() >= 2 {
            out.push_str(&format!("\\mathrm{{{letters}}}"));
        } else {
            out.push_str(letters);
        }
        letters.clear();
    };
    let mut skip = 0;
    // Whether the letter before, at each depth, has a superscript or a subscript already.
    let mut taken = vec![[false; 2]];
    for (i, e) in evs.iter().enumerate() {
        if i < skip {
            continue;
        }
        if let Some((top, bottom)) = fraction(evs, i) {
            flush(&mut letters, &mut out);
            out.push_str(&format!("\\frac{{{}}}{{{}}}", tex(&evs[i + 1..top]), tex(&evs[top + 2..bottom])));
            skip = bottom + 1;
            continue;
        }
        if let (Ev::Char(_), Some(t)) = (e, taken.last_mut()) {
            *t = [false; 2];
        }
        match e {
            Ev::Char(g)
                if g.accent.is_none() && g.text.chars().all(|c| c.is_ascii_alphabetic()) =>
            {
                letters.push_str(&g.text);
            }
            Ev::Char(g) => {
                flush(&mut letters, &mut out);
                let mut s = String::new();
                for c in g.text.chars() {
                    tex_char(c, &mut s);
                }
                match g
                    .accent
                    .and_then(|a| ACCENTS.iter().find(|(c, ..)| *c == a))
                {
                    Some((_, cmd, _)) => out.push_str(&format!("\\{cmd}{{{s}}}")),
                    None => out.push_str(&s),
                }
            }
            Ev::Open(sub) => {
                flush(&mut letters, &mut out);
                if let Some(t) = taken.last_mut() {
                    // TeX takes one of each.
                    if std::mem::replace(&mut t[usize::from(*sub)], true) {
                        out.push_str("{}");
                        *t = [!*sub, *sub];
                    }
                }
                taken.push([false; 2]);
                out.push_str(if *sub { "_{" } else { "^{" });
            }
            Ev::Close => {
                flush(&mut letters, &mut out);
                taken.pop();
                out.push('}');
            }
        }
    }
    flush(&mut letters, &mut out);
    out
}

fn plain_glyph(g: &Glyph, out: &mut String) {
    out.push_str(&g.text);
    if let Some((.., comb)) = g
        .accent
        .and_then(|a| ACCENTS.iter().find(|(c, ..)| *c == a))
    {
        out.push(*comb);
    }
}

/// How a line is written out.
pub enum Style {
    /// Text, with words that carry scripts turned into math placeholders.
    Text,
    /// Plain characters; scripts are marked with `_` and `^` (code blocks).
    Code,
}

/// Joins the words of one formula that has spaces inside its parentheses: `p_σ(a` `|` `s)`.
fn join_formulas(words: Vec<Vec<Glyph>>, line: &Line) -> Vec<Vec<Glyph>> {
    const MOST: usize = 5;
    let count = |w: &[Glyph], c: char| w.iter().filter(|g| g.text.starts_with(c)).count() as i32;
    let open = |w: &[Glyph]| count(w, '(') - count(w, ')');
    // Prose and citations never belong to it.
    let formula = |w: &[Glyph]| {
        let mut letters = 0;
        let mut digits = 0;
        w.iter().all(|g| {
            let c = g.text.chars().next().unwrap_or(' ');
            letters = if c.is_ascii_alphabetic() && g.size > 0.82 * line.size { letters + 1 } else { 0 };
            digits = if c.is_ascii_digit() { digits + 1 } else { 0 };
            letters < 2 && digits < 4 && !matches!(c, '[' | ']' | ';')
        })
    };
    let mut out: Vec<Vec<Glyph>> = Vec::with_capacity(words.len());
    let mut i = 0;
    while i < words.len() {
        let mut w = words[i].clone();
        i += 1;
        if open(&w) == 1 && has_script(&script_events(&w, line.y, line.size)) {
            let mut left = 1;
            let more = words[i..].iter().take(MOST).take_while(|n| formula(n)).position(|n| {
                left += open(n);
                left <= 0
            });
            if let Some(more) = more.filter(|_| left == 0) {
                w.extend(words[i..=i + more].iter().flatten().cloned());
                i += more + 1;
            }
        }
        out.push(w);
    }
    out
}

/// Whether a raised number after `word` is its power (`cm²`, `log²`), not a footnote's.
fn takes_power(word: &str) -> bool {
    let w = word.trim_start_matches(['(', '[']);
    w.contains('/')
        || matches!(w, "nm" | "mm" | "cm" | "dm" | "km" | "ft" | "log" | "ln" | "exp" | "sin" | "cos" | "tan" | "sinh" | "cosh" | "tanh")
}

pub fn render(glyphs: &[Glyph], line: &Line, style: Style, b: &mut Builder) -> String {
    let mut out: Vec<String> = Vec::new();
    for w in join_formulas(words(glyphs, line.size), line) {
        let evs = script_events(&w, line.y, line.size);
        let accented = w.iter().any(|g| g.accent.is_some());
        // A footnote or affiliation mark after a word (`Vaswani∗`, `Lin1,2`) is not math.
        let is_mark = |e: &Ev| match e {
            Ev::Char(g) => g.text.chars().all(|c| {
                c.is_ascii_digit() || matches!(c, ',' | '–' | '∗' | '*' | '†' | '‡' | '§' | '¶' | '⋄' | '⋆' | '◦' | '∘')
            }),
            _ => true,
        };
        let plain =
            |e: &Ev| matches!(e, Ev::Char(g) if !g.text.chars().any(|c| MATH_SIGNS.contains(c)));
        let letters = |evs: &[Ev]| {
            evs.iter()
                .filter(|e| matches!(e, Ev::Char(g) if g.text.chars().all(char::is_alphabetic)))
                .count()
        };
        // `word¹`, `word.¹` or `¹word`: one superscript of marks at either end.
        let opens: Vec<usize> = evs
            .iter()
            .enumerate()
            .filter(|(_, e)| matches!(e, Ev::Open(_)))
            .map(|(k, _)| k)
            .collect();
        let close = evs.iter().position(|e| matches!(e, Ev::Close));
        let text = |evs: &[Ev]| {
            evs.iter()
                .filter_map(|e| match e {
                    Ev::Char(g) => Some(g.text.as_str()),
                    _ => None,
                })
                .collect::<String>()
        };
        let ends = |e: &Ev| matches!(e, Ev::Char(g) if g.text.chars().all(|c| ".,;:)]".contains(c)));
        // A mark that stands alone: the number of a footnote, or a sign explained under a table.
        if let (Style::Text, [0], Some(c)) = (&style, opens.as_slice(), close) {
            let mark = text(&evs[..c]);
            if matches!(evs[0], Ev::Open(false)) && evs[..c].iter().all(is_mark) && evs[c + 1..].iter().all(ends) && !mark.contains(['◦', '∘']) {
                let sign: String = mark.chars().filter(|c| !c.is_ascii_digit() && !matches!(c, ',' | '–')).collect();
                let rest = sign + &text(&evs[c + 1..]);
                match out.last_mut() {
                    Some(l) if rest.chars().all(|c| ".,;:)]".contains(c)) => l.push_str(&rest),
                    _ if rest.is_empty() => {}
                    _ => out.push(rest),
                }
                continue;
            }
        }
        let mark = match (opens.as_slice(), close) {
            ([k], Some(c)) if matches!(evs[*k], Ev::Open(false)) && *k >= 2 => {
                evs[..*k].iter().all(plain)
                    && letters(&evs[..*k]) >= 2
                    && !takes_power(&text(&evs[..*k]))
                    && !matches!(evs[*k - 1], Ev::Char(g) if g.text.chars().all(|c| c.is_ascii_digit()))
                    && evs[*k..c].iter().all(is_mark)
                    && evs[c + 1..].iter().all(ends)
            }
            ([0], Some(c)) if matches!(evs[0], Ev::Open(false)) => {
                evs[..c].iter().all(is_mark)
                    && evs[c + 1..].iter().all(plain)
                    && letters(&evs[c + 1..]) >= 2
            }
            _ => false,
        };
        // `University²University`: a mark between two words that touch it.
        let between = match (opens.as_slice(), close) {
            ([k], Some(c)) if *k >= 3 && matches!(evs[*k], Ev::Open(false)) => {
                evs[*k..c].iter().all(is_mark)
                    && evs[..*k].iter().all(plain)
                    && evs[c + 1..].iter().all(plain)
                    && letters(&evs[..*k]) >= 2
                    && letters(&evs[c + 1..]) >= 3
            }
            _ => false,
        };
        match style {
            Style::Text if between => {
                out.push(text(&evs[..opens[0]]));
                out.push(text(&evs[close.unwrap() + 1..]));
            }
            Style::Text if mark => {
                // Keep the word, drop the mark.
                let mut depth = 0;
                let mut word = String::new();
                for e in &evs {
                    match e {
                        Ev::Open(_) => depth += 1,
                        Ev::Close => depth -= 1,
                        Ev::Char(g) if depth == 0 => word.push_str(&g.text),
                        _ => {}
                    }
                }
                out.push(word);
            }
            Style::Text if has_script(&evs) || accented => {
                // Keep sentence punctuation outside the math.
                let mut cut = evs.len();
                let count = |evs: &[Ev], c: &str| {
                    evs.iter()
                        .filter(|e| matches!(e, Ev::Char(g) if g.text == c))
                        .count()
                };
                while cut > 0 {
                    match evs[cut - 1] {
                        Ev::Char(g) if matches!(g.text.as_str(), "." | "," | ";" | ":") => cut -= 1,
                        // A closing parenthesis opened before the math.
                        Ev::Char(g)
                            if g.text == ")"
                                && count(&evs[..cut], ")") > count(&evs[..cut], "(") =>
                        {
                            cut -= 1
                        }
                        _ => break,
                    }
                }
                // …and a parenthesis that opens before the math and closes after it.
                let open = usize::from(
                    matches!(evs[0], Ev::Char(g) if g.text == "(") && cut > 1 && count(&evs[..cut], "(") > count(&evs[..cut], ")"),
                );
                let head = if open == 1 { "(" } else { "" };
                let tail: String = evs[cut..]
                    .iter()
                    .filter_map(|e| match e {
                        Ev::Char(g) => Some(g.text.as_str()),
                        _ => None,
                    })
                    .collect();
                out.push(format!("{head}{}{tail}", b.math(&tex(&evs[open..cut]))));
            }
            Style::Code if has_script(&evs) => {
                let mut s = String::new();
                for e in &evs {
                    match e {
                        Ev::Open(true) => s.push('_'),
                        Ev::Open(false) => s.push('^'),
                        Ev::Close => {}
                        Ev::Char(g) => plain_glyph(g, &mut s),
                    }
                }
                out.push(s);
            }
            _ => {
                let mut s = String::new();
                for g in &w {
                    plain_glyph(g, &mut s);
                }
                out.push(s);
            }
        }
    }
    out.join(" ")
}

/// TeX for a whole line or part of one (display equations).
pub fn line_tex(glyphs: &[Glyph], line: &Line) -> String {
    let mut out = String::new();
    for w in words(glyphs, line.size) {
        let t = tex(&script_events(&w, line.y, line.size));
        let joins_words = out.ends_with(|c: char| c.is_alphanumeric() || c == '}')
            && t.starts_with(|c: char| c.is_alphanumeric() || c == '\\');
        if joins_words {
            out.push_str("\\ ");
        } else if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&t);
    }
    out
}

static EQ_NUMBER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s\((\d{1,3}[a-z]?)\)$").unwrap());
static CODE_LINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(\d{1,2})\s").unwrap());

const MATH_SIGNS: &str = "=≤≥<>∈∉⊆⊂⊇⊃∪∩∑∏∫←→⇒⇔≈≃≡∝∀∃×·∥∇∂±∓≪≫";

pub fn plain_text(l: &Line) -> String {
    l.plain(0..l.glyphs.len())
}

/// A numbered display equation: the line ends with `(n)` and is mostly symbols.
pub fn equation_number(l: &Line) -> Option<(String, usize)> {
    let text = plain_text(l);
    let caps = EQ_NUMBER.captures(&text)?;
    let before = &text[..caps.get(0)?.start()];
    let prose = before
        .split_whitespace()
        .filter(|w| w.len() >= 3 && w.chars().all(|c| c.is_lowercase()))
        .count();
    let scripted = has_script(&script_events(&l.glyphs, l.y, l.size));
    if prose > 3 || !(scripted || before.chars().any(|c| MATH_SIGNS.contains(c))) {
        return None;
    }
    // Glyphs of the number: everything from the last "(" on.
    let start = l.glyphs.iter().rposition(|g| g.text.starts_with('('))?;
    Some((caps[1].to_string(), start))
}

/// Whether a glyph is part of a formula: a symbol, or set in a math font.
pub fn is_math(g: &Glyph) -> bool {
    g.style & style::MATH != 0 || g.text.chars().any(|c| MATH_SIGNS.contains(c) || matches!(c, 'Α'..='ω' | '+' | '−'))
}

/// Reads a table's lines as rows of cells. `None` when the lines don't form a grid (cells that
/// hold whole sentences, text over several columns), which is better shown as a picture.
pub fn table_rows(lines: &[Line], b: &mut Builder) -> Option<Vec<Vec<String>>> {
    // A column gap is a band of x that nearly no line writes in. Rows of a single cell (group
    // names) say nothing about columns.
    let cells: Vec<Vec<(f64, f64)>> = lines
        .iter()
        .map(|l| {
            words(&l.glyphs, l.size)
                .iter()
                .map(|w| (w[0].x, w.iter().map(|g| g.end).fold(0., f64::max)))
                .collect()
        })
        .collect();
    let multi: Vec<usize> = (0..lines.len()).filter(|i| lines[*i].runs().len() >= 2).collect();
    if multi.len() < 2 {
        return None;
    }
    let x0 = lines.iter().map(Line::x0).fold(f64::MAX, f64::min);
    let x1 = lines.iter().map(Line::x1).fold(0., f64::max);
    let size = lines.iter().map(|l| l.size).sum::<f64>() / lines.len() as f64;
    const STEP: f64 = 0.5;
    let bins = ((x1 - x0) / STEP).ceil() as usize + 1;
    let mut cover = vec![0usize; bins];
    for i in &multi {
        let mut hit = vec![false; bins];
        for (a, z) in &cells[*i] {
            let (a, z) = (((a - x0) / STEP) as usize, ((z - x0) / STEP).ceil() as usize);
            hit[a.min(bins)..z.min(bins)].fill(true);
        }
        cover.iter_mut().zip(hit).for_each(|(c, h)| *c += usize::from(h));
    }
    let slack = multi.len() / 7;
    let mut cuts: Vec<f64> = Vec::new();
    let mut start = None;
    for (k, c) in cover.iter().enumerate() {
        match (*c <= slack, start) {
            (true, None) => start = Some(k),
            (false, Some(s)) => {
                if s > 0 && (k - s) as f64 * STEP >= 0.55 * size {
                    cuts.push(x0 + (s + k) as f64 / 2. * STEP);
                }
                start = None;
            }
            _ => {}
        }
    }
    if cuts.is_empty() || cuts.len() > 40 {
        return None;
    }
    let mut rows: Vec<Vec<String>> = Vec::new();
    let (mut filled, mut wordy) = (0usize, 0usize);
    for l in lines {
        let mut row: Vec<Vec<Glyph>> = vec![Vec::new(); cuts.len() + 1];
        // A cell that spans columns stays whole, in the first of them.
        for r in l.runs() {
            let run = &l.glyphs[r.clone()];
            let end = run.iter().map(|g| g.end).fold(0., f64::max);
            let spans = cuts.iter().any(|c| run.iter().any(|g| g.x < *c && g.end > *c));
            for w in words(run, l.size) {
                let mid = if spans { (run[0].x, end).0 + 0.1 } else { (w[0].x + w.iter().map(|g| g.end).fold(0., f64::max)) / 2. };
                row[cuts.iter().filter(|c| **c < mid).count()].extend(w);
            }
        }
        let row: Vec<String> = row.iter().map(|g| render(g, l, Style::Text, b)).collect();
        filled += row.iter().filter(|c| !c.is_empty()).count();
        wordy += row.iter().skip(1).filter(|c| c.split(' ').count() > 5).count();
        rows.push(row);
    }
    (wordy * 8 <= filled && filled * 5 >= rows.len() * (cuts.len() + 1) * 2).then_some(rows)
}

/// Numbered pseudocode: three or more lines in a row that start with increasing small numbers.
pub fn code_len(lines: &[Line]) -> usize {
    let mut n = 0;
    let mut last = 0u32;
    while n < lines.len() {
        let text = plain_text(&lines[n]);
        let Some(num) = CODE_LINE
            .captures(&text)
            .and_then(|c| c[1].parse::<u32>().ok())
        else {
            break;
        };
        if num <= last || num > last + 3 {
            break;
        }
        last = num;
        n += 1;
    }
    if n >= 3 { n } else { 0 }
}

pub fn median_pitch(lines: &[Line]) -> f64 {
    let mut d: Vec<f64> = lines
        .windows(2)
        .map(|w| w[1].y - w[0].y)
        .filter(|d| *d > 0.)
        .collect();
    if d.is_empty() {
        return f64::MAX;
    }
    d.sort_by(f64::total_cmp);
    d[d.len() / 2]
}

pub fn header_footer_key(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_space = true;
    for c in s.chars() {
        if c.is_ascii_digit() {
            continue;
        }
        if c.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            for lc in c.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        }
    }
    out.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Glyphs for `text`, one per character, 5 units wide each at size 10.
    fn word(x: f64, y: f64, size: f64, text: &str) -> Vec<Glyph> {
        text.chars()
            .enumerate()
            .filter(|(_, c)| *c != ' ')
            .map(|(i, c)| Glyph::new(x + i as f64 * 0.5 * size, y, size, &c.to_string()))
            .collect()
    }

    #[test]
    fn subscripts_become_tex() {
        // x_0 = Top_{K_0, p_d}
        let mut g = vec![
            Glyph::new(0., 100., 10., "x"),
            Glyph::new(5., 101.5, 7., "0"),
        ];
        g.extend(word(20., 100., 10., "Top"));
        g.push(Glyph::new(35., 101.5, 7., "K"));
        g.push(Glyph::new(38.5, 102.5, 5., "0"));
        g.push(Glyph::new(41., 101.5, 7., ","));
        g.push(Glyph::new(44.5, 101.5, 7., "p"));
        g.push(Glyph::new(48., 102.5, 5., "d"));
        let l = Line::new(g.clone());
        let ws = words(&l.glyphs, l.size);
        assert_eq!(ws.len(), 2);
        assert_eq!(tex(&script_events(&ws[0], l.y, l.size)), "x_{0}");
        assert_eq!(
            tex(&script_events(&ws[1], l.y, l.size)),
            "\\mathrm{Top}_{K_{0},p_{d}}"
        );
        let mut b = Builder::default();
        assert_eq!(render(&l.glyphs, &l, Style::Text, &mut b), "⟦M0⟧ ⟦M1⟧");
        assert_eq!(b.math, vec!["x_{0}", "\\mathrm{Top}_{K_{0},p_{d}}"]);
    }

    /// A line of pieces: text, x, how far below the baseline, size.
    fn read(pieces: &[(&str, f64, f64, f64)]) -> String {
        let glyphs: Vec<Glyph> = pieces.iter().flat_map(|(t, x, dy, size)| word(*x, 100. + dy, *size, t)).collect();
        let l = Line::new(glyphs);
        let mut b = Builder::default();
        let s = render(&l.glyphs, &l, Style::Text, &mut b);
        b.math.iter().enumerate().fold(s, |s, (i, m)| s.replace(&format!("⟦M{i}⟧"), &format!("${m}$")))
    }

    #[test]
    fn a_script_across_a_gap_leaves_the_word_before_it_alone() {
        assert_eq!(read(&[("introduce", 0., 0., 10.), ("1", 52., 1.5, 7.), ("here", 60., 0., 10.)]), "introduce $_{1}$ here");
        assert_eq!(read(&[("Top", 0., 0., 10.), ("K", 15.5, 1.5, 7.)]), "$\\mathrm{Top}_{K}$");
    }

    #[test]
    fn math_uses_letters_that_can_be_drawn() {
        assert_eq!(read(&[("𝜋", 0., 0., 10.), ("𝜃", 5., 1.5, 7.)]), "$π_{θ}$");
        assert_eq!(read(&[("𝝁", 0., 0., 10.), ("i", 5., 1.5, 7.)]), "$\\boldsymbol{μ}_{i}$");
        assert_eq!([plain_greek('𝛼'), plain_greek('𝛺'), plain_greek('𝜕'), plain_greek('𝑥')], [Some(('α', false)), Some(('Ω', false)), Some(('∂', false)), None]);
        let g = [Glyph::new(0., 100., 10., "x"), Glyph::new(5., 102., 7., "a"), Glyph::new(9., 96., 7., "b"), Glyph::new(13., 102., 7., "c")];
        assert_eq!(tex(&[Ev::Char(&g[0]), Ev::Open(true), Ev::Char(&g[1]), Ev::Close, Ev::Open(true), Ev::Char(&g[3]), Ev::Close]), "x_{a}{}_{c}");
    }

    #[test]
    fn marks_after_words_are_not_math() {
        assert_eq!(read(&[("games", 0., 0., 10.), ("13–15", 25., -4., 6.), (".", 40., 0., 10.)]), "games.");
        assert_eq!(read(&[("library", 0., 0., 10.), ("2", 35., -4., 6.), (".", 38., 0., 10.)]), "library.");
        assert_eq!(read(&[("rad/s", 0., 0., 10.), ("2", 25., -4., 6.)]), "$\\mathrm{rad}/s^{2}$");
        assert_eq!(read(&[("cm", 0., 0., 10.), ("2", 10., -4., 6.)]), "$\\mathrm{cm}^{2}$");
        assert_eq!(read(&[("Tilt", 0., 0., 10.), ("30", 25., 0., 10.), ("◦", 35., -4., 6.)]), "Tilt $30^{∘}$");
        assert_eq!(read(&[("about", 0., 0., 10.), ("∼", 28., -1., 7.), ("100", 32., 0., 10.)]), "about ∼100");
    }

    #[test]
    fn small_fractions_and_spaced_arguments_are_one_formula() {
        assert_eq!(read(&[("size", 0., 0., 10.), ("H", 24., -4., 7.), ("p", 24., 4., 7.), ("here", 32., 0., 10.)]), "size $\\frac{H}{p}$ here");
        assert_eq!(read(&[("policy", 0., 0., 10.), ("p", 34., 0., 10.), ("i", 39., 1.5, 7.), ("(a", 43., 0., 10.), ("|", 56., 0., 10.), ("s)", 64., 0., 10.), ("wins", 78., 0., 10.)]), "policy $p_{i}(a|s)$ wins");
        // Prose in parentheses is not a formula.
        assert_eq!(read(&[("x", 0., 0., 10.), ("i", 5., 1.5, 7.), ("(we", 9., 0., 10.), ("use", 28., 0., 10.), ("it)", 47., 0., 10.)]), "$x_{i}(\\mathrm{we}$ use it)");
    }

    #[test]
    fn punctuation_stays_outside_math_and_accents_attach() {
        let mut g = vec![
            Glyph::new(0., 100., 10., "x"),
            Glyph::new(5., 101.5, 7., "i"),
        ];
        g.push(Glyph::new(8.5, 100., 10., "."));
        let mut hat = vec![
            Glyph::new(30., 100., 10., "a"),
            Glyph::new(30.2, 100., 10., "ˆ"),
        ];
        attach_accents(&mut hat);
        assert_eq!(hat.len(), 1);
        g.extend(hat);
        let l = Line::new(g);
        let mut b = Builder::default();
        assert_eq!(render(&l.glyphs, &l, Style::Text, &mut b), "⟦M0⟧. ⟦M1⟧");
        assert_eq!(b.math, vec!["x_{i}", "\\hat{a}"]);
    }
}
