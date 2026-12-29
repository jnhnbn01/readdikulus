//! Math letters that a PDF draws as filled outlines instead of text (a hand-drawn `π` in a model's
//! name). Read as text alone they are missing, and their subscripts end up on the word before.

use crate::layout::{style, Glyph};
use std::sync::LazyLock;

/// Rows and columns of a shape's raster.
const N: usize = 20;
const MAX_POINTS: usize = 1500;

struct Shape {
    letter: char,
    /// Width by height.
    aspect: f64,
    /// Bottom edge (from the baseline up) and height, in ems.
    bottom: f64,
    height: f64,
    rows: [u32; N],
}

static SHAPES: LazyLock<Vec<Shape>> = LazyLock::new(|| {
    include_str!("pdf_symbols.txt")
        .lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| {
            let mut f = l.split(' ');
            let letter = f.next()?.chars().next()?;
            let mut n = || f.next()?.parse::<f64>().ok();
            let (aspect, bottom, height) = (n()?, n()?, n()?);
            let hex = f.next()?;
            let mut rows = [0; N];
            for (i, r) in rows.iter_mut().enumerate() {
                *r = u32::from_str_radix(hex.get(i * 5..i * 5 + 5)?, 16).ok()?;
            }
            Some(Shape { letter, aspect, bottom, height, rows })
        })
        .collect()
});

/// The path being drawn, as polygons in page space (y up).
#[derive(Clone, Debug, Default)]
pub struct Path {
    polygons: Vec<Vec<(f64, f64)>>,
    points: usize,
}

impl Path {
    pub fn start(&mut self, p: (f64, f64)) {
        self.points += 1;
        if self.points <= MAX_POINTS {
            self.polygons.push(vec![p]);
        }
    }
    pub fn line(&mut self, p: (f64, f64)) {
        self.points += 1;
        if self.points <= MAX_POINTS {
            match self.polygons.last_mut() {
                Some(l) => l.push(p),
                None => self.polygons.push(vec![p]),
            }
        }
    }
    pub fn curve(&mut self, from: (f64, f64), a: (f64, f64), b: (f64, f64), to: (f64, f64)) {
        for i in 1..=8 {
            let t = f64::from(i) / 8.;
            let u = 1. - t;
            let mix = |f: f64, a: f64, b: f64, c: f64| u * u * u * f + 3. * u * u * t * a + 3. * u * t * t * b + t * t * t * c;
            self.line((mix(from.0, a.0, b.0, to.0), mix(from.1, a.1, b.1, to.1)));
        }
    }
    /// Left, bottom, right and top.
    fn bounds(&self) -> [f64; 4] {
        self.polygons.iter().flatten().fold([f64::MAX, f64::MAX, f64::MIN, f64::MIN], |b, p| {
            [b[0].min(p.0), b[1].min(p.1), b[2].max(p.0), b[3].max(p.1)]
        })
    }
    /// Whether it has the size and detail of a letter.
    fn letter_like(&self) -> bool {
        let [x0, y0, x1, y1] = self.bounds();
        (12..=MAX_POINTS).contains(&self.points) && (1.5..40.).contains(&(x1 - x0)) && (1.5..40.).contains(&(y1 - y0))
    }
    fn raster(&self) -> [u32; N] {
        let [x0, y0, x1, y1] = self.bounds();
        let mut rows = [0; N];
        for (r, row) in rows.iter_mut().enumerate() {
            let y = y1 - (r as f64 + 0.5) / N as f64 * (y1 - y0);
            let mut cuts: Vec<(f64, i32)> = Vec::new();
            for p in &self.polygons {
                for (i, a) in p.iter().enumerate() {
                    let b = p[(i + 1) % p.len()];
                    if (a.1 <= y) != (b.1 <= y) {
                        cuts.push((a.0 + (y - a.1) / (b.1 - a.1) * (b.0 - a.0), if b.1 > a.1 { 1 } else { -1 }));
                    }
                }
            }
            for c in 0..N {
                let x = x0 + (c as f64 + 0.5) / N as f64 * (x1 - x0);
                let winding: i32 = cuts.iter().filter(|(at, _)| *at <= x).map(|(_, d)| d).sum();
                *row = *row << 1 | u32::from(winding != 0);
            }
        }
        rows
    }
    /// The letter this is, when one fits clearly better than every other.
    fn letter(&self) -> Option<&'static Shape> {
        let [x0, y0, x1, y1] = self.bounds();
        let aspect = (x1 - x0) / (y1 - y0);
        let rows = self.raster();
        let fit = |s: &Shape| {
            let count = |f: fn(u32, u32) -> u32| s.rows.iter().zip(&rows).map(|(a, b)| f(*a, *b).count_ones()).sum::<u32>();
            f64::from(count(|a, b| a & b)) / f64::from(count(|a, b| a | b).max(1))
        };
        let (best, score) = SHAPES
            .iter()
            .filter(|s| (0.75..1.33).contains(&(s.aspect / aspect)))
            .map(|s| (s, fit(s)))
            .max_by(|a, b| a.1.total_cmp(&b.1))?;
        let next = SHAPES.iter().filter(|s| s.letter != best.letter).map(fit).fold(0., f64::max);
        (score >= 0.62 && score - next >= 0.12).then_some(best)
    }
}

/// A filled outline, and how many glyphs the page had when it was drawn.
pub struct Drawn {
    outline: Path,
    at: usize,
}

impl Drawn {
    pub fn new(outline: &Path, at: usize) -> Option<Drawn> {
        outline.letter_like().then(|| Drawn { outline: outline.clone(), at })
    }
}

/// Puts the letters among `drawn` into the text they were drawn in. Returns the areas they cover
/// (left, top, right, bottom; y down).
pub fn insert(glyphs: &mut Vec<Glyph>, drawn: &[Drawn], page_height: f64) -> Vec<[f64; 4]> {
    let mut found: Vec<(usize, f64, Glyph)> = Vec::new();
    for d in drawn {
        let [x0, y0, x1, y1] = d.outline.bounds();
        let (top, bottom) = (page_height - y1, page_height - y0);
        // The text right before it, or right after it: its subscript (`0.5`) comes first, so the
        // largest of the next characters on its line.
        let near = |g: &Glyph| (g.y - bottom).abs() < 0.5 * g.size && x0 - g.end < 1.5 * g.size && g.x - x1 < 1.5 * g.size;
        let before = d.at.checked_sub(1).and_then(|i| glyphs.get(i)).filter(|g| near(g) && x0 > g.x);
        let next = &glyphs[d.at.min(glyphs.len())..];
        let after = next.first().filter(|g| near(g) && g.x > x0).and_then(|_| {
            next.iter()
                .take(12)
                .take_while(|g| g.x > x0 && (g.y - bottom).abs() < 0.5 * g.size)
                .max_by(|a, b| a.size.total_cmp(&b.size))
        });
        let Some(text) = [before, after].into_iter().flatten().max_by(|a, b| a.size.total_cmp(&b.size)) else { continue };
        let (y, size) = (text.y, text.size);
        let Some(s) = d.outline.letter() else { continue };
        let height = y1 - y0;
        let base = bottom + s.bottom / s.height * height;
        let covered = |g: &Glyph| (g.y - y).abs() < 0.5 * size && g.end.min(x1) - g.x.max(x0) > 0.4 * (x1 - x0);
        if (base - y).abs() > 0.15 * size || !(0.6..1.6).contains(&(height / size / s.height)) || glyphs.iter().any(covered) {
            continue;
        }
        let g = Glyph {
            x: x0,
            end: x1,
            text: s.letter.to_string(),
            accent: None,
            space_after: false,
            style: style::MATH | style::ITALIC,
            ..text.clone()
        };
        found.push((d.at, top, g));
    }
    if found.is_empty() {
        return Vec::new();
    }
    let areas = found.iter().map(|(_, top, g)| [g.x, *top, g.end, g.y]).collect();
    for (at, _, g) in found.into_iter().rev() {
        glyphs.insert(at.min(glyphs.len()), g);
    }
    glyphs.iter_mut().enumerate().for_each(|(i, g)| g.seq = i);
    areas
}

#[cfg(test)]
mod tests {
    use crate::layout::{lines, render, Style};
    use crate::model::Builder;
    use crate::pdfread::{read, tests::pdf};

    /// The `π` of a real paper, drawn from (0, 0) at 9 points.
    const PI: &str = "4.0056 3.8598 m 4.0056 3.26306 l 3.05736 3.26306 l 2.97559 2.02051 l 2.95924 1.8052 2.95108 1.61859 2.95108 1.46053 c 2.95108 1.08177 2.99467 0.85016 3.08186 0.76567 c 3.17178 0.68394 3.27942 0.64305 3.40479 0.64305 c 3.66635 0.64305 3.82169 0.8079 3.87074 1.1376 c 4.01787 1.1376 l 3.92793 0.38011 3.62549 0.00134 3.11047 0.00134 c 2.87068 0.00134 2.67723 0.07492 2.53009 0.22205 c 2.38564 0.36919 2.31345 0.5872 2.31345 0.87604 c 2.31345 1.06677 2.34206 1.47005 2.39926 2.0859 c 2.50964 3.26306 l 1.6431 3.26306 l 1.58588 2.27116 1.51642 1.54636 1.43465 1.0886 c 1.3556 0.6308 1.26706 0.33514 1.16899 0.20164 c 1.07361 0.06808 0.94283 0.00134 0.7766 0.00134 c 0.65125 0.00134 0.54497 0.03812 0.45778 0.11168 c 0.37329 0.18529 0.33105 0.282 0.33105 0.40189 c 0.33105 0.51636 0.40462 0.67302 0.55179 0.87195 c 0.76704 1.16078 0.92783 1.46053 1.0341 1.7712 c 1.14038 2.08455 1.22075 2.58183 1.27525 3.26306 c 0.9973 3.26306 l 0.77386 3.26306 0.60219 3.21265 0.48228 3.11183 c 0.36513 3.01372 0.25339 2.87204 0.14711 2.68674 c 0.0 2.68674 l 0.07901 2.97832 0.18118 3.21811 0.30655 3.4061 c 0.43187 3.59413 0.55995 3.71677 0.69073 3.77397 c 0.82426 3.83119 1.05998 3.8598 1.39784 3.8598 c h f";

    /// The page's lines as the reader writes them, with the math put back in.
    fn text(content: &str) -> Vec<String> {
        let mut page = read(&pdf(content, "/Font << /F1 5 0 R >>", &["<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"])).unwrap().pages.remove(0);
        let mut b = Builder::default();
        lines(std::mem::take(&mut page.glyphs))
            .iter()
            .map(|l| {
                let s = render(&l.glyphs, l, Style::Text, &mut b);
                b.math.iter().enumerate().fold(s, |s, (i, m)| s.replace(&format!("⟦M{i}⟧"), &format!("${m}$")))
            })
            .collect()
    }

    #[test]
    fn a_drawn_letter_is_read_with_its_subscript() {
        // "model" ends at 47.5, the π is drawn at 52 and its subscript follows at 56.
        let line = format!(
            "BT /F1 9 Tf 20 100 Td (model) Tj ET q 1 0 0 1 48 100 cm {PI} Q BT /F1 6 Tf 52 99 Td (1) Tj /F1 9 Tf 7 1 Td (can plan) Tj ET \
             q 1 0 0 1 20 80 cm {PI} Q BT /F1 6 Tf 24 79 Td (0.5) Tj /F1 9 Tf 12 1 Td (can too) Tj ET"
        );
        assert_eq!(text(&line), ["model $π_{1}$ can plan", "$π_{0.5}$ can too"]);
    }

    #[test]
    fn other_drawings_stay_drawings() {
        // A box as big as a letter, and a π far from any text.
        let boxed = format!("BT /F1 9 Tf 20 100 Td (model) Tj ET q 1 0 0 1 48 100 cm 0 0 4 4 re f Q q 1 0 0 1 120 160 cm {PI} Q BT /F1 9 Tf 56 100 Td (plans) Tj ET");
        assert_eq!(text(&boxed), ["model plans"]);
    }
}
