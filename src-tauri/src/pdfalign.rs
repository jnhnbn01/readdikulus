//! Character-level alignment of paper text to PDF word boxes.
//!
//! PDF extraction often breaks words apart ("Predictio n", "L abs") or glues them together, so
//! matching word by word loses whole passages. Here both sides are reduced to a stream of folded
//! letters and digits; passages are found as chains of exact runs in that stream, which survives
//! odd spacing, hyphenation, inline math, footnotes and page breaks in the middle of a sentence.

use crate::pdfmap::{merge_line_rects, PdfMap};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Length of the exact runs that seed a match.
const SEED: usize = 8;
/// A run of the PDF text at most this long between two matched runs is taken as part of the passage
/// (inline math, a differing symbol) and is highlighted with it.
const FILL_GAP: usize = 60;
/// Farthest two parts of one passage can be apart (a figure page between them), in characters.
const MAX_GAP: usize = 12_000;
const MAX_RUNS: usize = 400;

#[derive(Deserialize, Clone, Debug)]
pub struct AlignItem {
    pub key: String,
    pub text: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PageRects {
    pub page_index: usize,
    /// `[left, bottom, right, top]` in PDF user space, one per line.
    pub rects: Vec<[f64; 4]>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Aligned {
    pub key: String,
    pub spans: Vec<PageRects>,
}

/// Adds the folded form of `c`: lower case, ligatures split, common accents dropped.
fn fold(c: char, out: &mut Vec<char>) {
    let split = match c {
        'ﬀ' => "ff",
        'ﬁ' => "fi",
        'ﬂ' => "fl",
        'ﬃ' => "ffi",
        'ﬄ' => "ffl",
        'ﬅ' | 'ﬆ' => "st",
        'æ' | 'Æ' => "ae",
        'œ' | 'Œ' => "oe",
        'ß' => "ss",
        _ => "",
    };
    if !split.is_empty() {
        out.extend(split.chars());
        return;
    }
    if !c.is_alphanumeric() {
        return;
    }
    for lc in c.to_lowercase() {
        out.push(match lc {
            'à'..='å' | 'ā' | 'ă' | 'ą' => 'a',
            'ç' | 'ć' | 'č' => 'c',
            'è'..='ë' | 'ē' | 'ė' | 'ę' | 'ě' => 'e',
            'ì'..='ï' | 'ī' | 'ı' => 'i',
            'ñ' | 'ń' | 'ň' => 'n',
            'ò'..='ö' | 'ø' | 'ō' | 'ő' => 'o',
            'ù'..='ü' | 'ū' | 'ů' | 'ű' => 'u',
            'ý' | 'ÿ' => 'y',
            'ś' | 'š' | 'ş' => 's',
            'ź' | 'ż' | 'ž' => 'z',
            'ł' => 'l',
            'ğ' => 'g',
            other if other.is_alphanumeric() => other,
            _ => continue,
        });
    }
}

/// Folded letters and digits of a passage, without `⟦…⟧` placeholders (math, images) and the
/// targets of Markdown links.
pub fn squash(text: &str) -> Vec<char> {
    let mut out = Vec::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut depth = 0usize;
    while let Some(c) = chars.next() {
        match c {
            '⟦' => depth += 1,
            '⟧' => depth = depth.saturating_sub(1),
            ']' if depth == 0 && chars.peek() == Some(&'(') => {
                // Only a link target; "[12](see below)" in running text has spaces.
                let target: String = chars.clone().skip(1).take_while(|&c| c != ')').collect();
                if (target.starts_with('#') || target.starts_with("http")) && !target.contains(' ') {
                    for _ in 0..target.chars().count() + 2 {
                        chars.next();
                    }
                }
            }
            _ if depth == 0 => fold(c, &mut out),
            _ => {}
        }
    }
    out
}

#[derive(Clone, Copy)]
struct Origin {
    page: u32,
    word: u32,
    /// Index of the character in its word, and the word's length.
    at: u16,
    of: u16,
}

/// The whole PDF as one searchable character stream.
pub struct PdfText<'a> {
    map: &'a PdfMap,
    chars: Vec<char>,
    origin: Vec<Origin>,
    page_start: Vec<usize>,
    seeds: HashMap<u64, Vec<u32>>,
}

fn seed_hash(run: &[char]) -> u64 {
    run.iter().fold(0xcbf2_9ce4_8422_2325, |h, &c| {
        (h ^ u64::from(u32::from(c))).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

/// An exact run shared by the passage (`q`) and the PDF (`p`).
#[derive(Clone, Copy, Debug)]
struct Run {
    q: usize,
    p: usize,
    len: usize,
}

/// Where a passage was found.
pub struct Found {
    /// Half-open character ranges in the PDF stream, in order.
    ranges: Vec<(usize, usize)>,
    /// Share of the passage's characters that matched, 0–1.
    pub coverage: f64,
}

impl<'a> PdfText<'a> {
    pub fn new(map: &'a PdfMap) -> Self {
        let mut chars = Vec::new();
        let mut origin = Vec::new();
        let mut page_start = Vec::with_capacity(map.pages.len());
        let mut buf = Vec::new();
        for (pi, page) in map.pages.iter().enumerate() {
            page_start.push(chars.len());
            for (wi, w) in page.words.iter().enumerate() {
                buf.clear();
                for c in w.t.chars() {
                    fold(c, &mut buf);
                }
                let of = buf.len().min(u16::MAX as usize) as u16;
                for (i, &c) in buf.iter().enumerate().take(of as usize) {
                    chars.push(c);
                    origin.push(Origin { page: pi as u32, word: wi as u32, at: i as u16, of });
                }
            }
        }
        let mut seeds: HashMap<u64, Vec<u32>> = HashMap::new();
        for (i, run) in chars.windows(SEED).enumerate() {
            seeds.entry(seed_hash(run)).or_default().push(i as u32);
        }
        Self { map, chars, origin, page_start, seeds }
    }

    pub fn page_offset(&self, page: usize) -> Option<usize> {
        self.page_start.get(page).copied()
    }

    fn word_start(&self, p: usize) -> bool {
        self.origin.get(p).is_some_and(|o| o.at == 0)
    }

    /// Maximal exact runs of at least `SEED` characters between `q` and the PDF.
    fn runs(&self, q: &[char]) -> Vec<Run> {
        let mut out = Vec::new();
        for (qi, window) in q.windows(SEED).enumerate() {
            let Some(hits) = self.seeds.get(&seed_hash(window)) else { continue };
            for &p in hits {
                let p = p as usize;
                if self.chars[p..p + SEED] != *window {
                    continue;
                }
                // Only where the run starts; the rest of it is found by extending.
                if qi > 0 && p > 0 && self.chars[p - 1] == q[qi - 1] {
                    continue;
                }
                let mut len = SEED;
                while qi + len < q.len() && p + len < self.chars.len() && self.chars[p + len] == q[qi + len] {
                    len += 1;
                }
                out.push(Run { q: qi, p, len });
            }
        }
        out
    }

    /// The runs worth chaining, in order.
    fn likely(mut out: Vec<Run>, expect: Option<usize>) -> Vec<Run> {
        if out.len() > MAX_RUNS {
            // Boilerplate that repeats all over: keep the longest runs, nearest first.
            let near = |r: &Run| expect.map_or(0, |e| r.p.abs_diff(e));
            out.sort_by(|a, b| b.len.cmp(&a.len).then(near(a).cmp(&near(b))));
            out.truncate(MAX_RUNS);
        }
        out.sort_by_key(|r| (r.q, r.p));
        out
    }

    /// Finds `q` in the PDF. `expect` is where it should be (the end of the passage before it) and
    /// only decides between otherwise similar places.
    pub fn find(&self, q: &[char], expect: Option<usize>) -> Option<Found> {
        self.chain(q, self.runs(q), expect)
    }

    fn chain(&self, q: &[char], runs: Vec<Run>, expect: Option<usize>) -> Option<Found> {
        let runs = Self::likely(runs, expect);
        if runs.is_empty() {
            return None;
        }
        let start_cost = |p: usize| -> f64 {
            let far = expect.map_or(0.0, |e| {
                if p >= e && p < e + 3_000 {
                    0.9 * (p - e) as f64 / 3_000.0
                } else {
                    1.0 + 3.0 * (p.abs_diff(e) as f64 / 20_000.0).min(1.0)
                }
            });
            far + if self.word_start(p) { 0.0 } else { 0.5 }
        };
        // The whole passage, word for word, where it is expected: no chain of parts can beat it, since
        // joining two parts alone costs 0.5.
        if let Some(r) = runs
            .iter()
            .filter(|r| r.len == q.len() && start_cost(r.p) < 0.5)
            .min_by(|a, b| start_cost(a.p).total_cmp(&start_cost(b.p)))
        {
            return Some(self.finish(q, &[*r]));
        }
        // Best chain of runs ending at each run, in order on both sides.
        let mut best: Vec<(f64, Option<usize>, usize)> = Vec::with_capacity(runs.len());
        for (i, r) in runs.iter().enumerate() {
            let mut top = (r.len as f64 - start_cost(r.p), None, 0usize);
            for (j, prev) in runs[..i].iter().enumerate() {
                let (q_end, p_end) = (prev.q + prev.len, prev.p + prev.len);
                // Runs may overlap by a few characters around a mismatch; trim the later one.
                let trim = q_end.saturating_sub(r.q).max(p_end.saturating_sub(r.p));
                if r.p <= prev.p || r.q <= prev.q || trim + 3 > r.len {
                    continue;
                }
                let p_gap = r.p + trim - p_end;
                let q_gap = r.q + trim - q_end;
                if p_gap > MAX_GAP {
                    continue;
                }
                let cost = if p_gap <= FILL_GAP + 2 * q_gap {
                    0.5
                } else {
                    (2.0 + (p_gap as f64 / 100.0).ln_1p() * 1.5).min(9.0)
                };
                let score = best[j].0 + (r.len - trim) as f64 - cost;
                if score > top.0 {
                    top = (score, Some(j), trim);
                }
            }
            best.push(top);
        }
        let mut at = (0..best.len()).max_by(|&a, &b| best[a].0.total_cmp(&best[b].0))?;
        let mut chain = Vec::new();
        loop {
            let (_, prev, trim) = best[at];
            let r = runs[at];
            chain.push(Run { q: r.q + trim, p: r.p + trim, len: r.len - trim });
            match prev {
                Some(j) => at = j,
                None => break,
            }
        }
        chain.reverse();
        Some(self.finish(q, &chain))
    }

    /// Fills small gaps and the ends of a chain, and measures how much of the passage it covers.
    fn finish(&self, q: &[char], chain: &[Run]) -> Found {
        let mut matched: usize = chain.iter().map(|r| r.len).sum();
        let mut ranges: Vec<(usize, usize)> = Vec::new();
        let (first, last) = (chain[0], chain[chain.len() - 1]);
        // Ends too short to hold a run of their own, next to a differing character.
        let (mut start, mut hits) = (first.p, 0);
        for back in 1..=first.q.min(first.p).min(2 * SEED) {
            if self.chars[first.p - back] == q[first.q - back] {
                hits += 1;
                if hits * 2 >= back {
                    start = first.p - back;
                }
            }
        }
        matched += if start < first.p { hits } else { 0 };
        let (q_end, p_end) = (last.q + last.len, last.p + last.len);
        let (mut end, mut hits) = (p_end, 0);
        for fwd in 0..(q.len() - q_end).min(self.chars.len() - p_end).min(2 * SEED) {
            if self.chars[p_end + fwd] == q[q_end + fwd] {
                hits += 1;
                if hits * 2 > fwd {
                    end = p_end + fwd + 1;
                }
            }
        }
        matched += if end > p_end { hits } else { 0 };

        for (i, r) in chain.iter().enumerate() {
            let from = if i == 0 { start } else { r.p };
            let to = if i + 1 == chain.len() { end } else { r.p + r.len };
            if let Some(prev) = ranges.last_mut() {
                let q_gap = r.q - (chain[i - 1].q + chain[i - 1].len);
                let same_page = self.origin[prev.1 - 1].page == self.origin[from].page;
                if from <= prev.1 || (same_page && from - prev.1 <= FILL_GAP + 2 * q_gap) {
                    prev.1 = to.max(prev.1);
                    continue;
                }
            }
            ranges.push((from, to));
        }
        Found { ranges, coverage: (matched as f64 / q.len() as f64).min(1.0) }
    }

    /// First exact occurrence of a short text between two stream positions, on word boundaries.
    fn find_short(&self, q: &[char], from: usize, to: usize) -> Option<Found> {
        let to = to.min(self.chars.len());
        if q.is_empty() || from + q.len() > to {
            return None;
        }
        (from..=to - q.len())
            .find(|&p| {
                self.word_start(p)
                    && self.chars[p..p + q.len()] == *q
                    && (p + q.len() == self.chars.len() || self.word_start(p + q.len()))
            })
            .map(|p| Found { ranges: vec![(p, p + q.len())], coverage: 1.0 })
    }

    /// Page rectangles covering the found characters.
    pub fn rects(&self, found: &Found) -> Vec<PageRects> {
        // First and last matched character of each word, in reading order.
        let mut words: Vec<(u32, u32, u16, u16, u16)> = Vec::new();
        for &(from, to) in &found.ranges {
            for o in &self.origin[from..to] {
                match words.last_mut() {
                    Some(w) if w.0 == o.page && w.1 == o.word => w.3 = o.at,
                    _ => words.push((o.page, o.word, o.at, o.at, o.of)),
                }
            }
        }
        let mut out: Vec<PageRects> = Vec::new();
        for (page, word, a, b, of) in words {
            let mut r = self.map.pages[page as usize].words[word as usize].r;
            // Words glued together by the extractor: take only the matched part.
            if of > 6 && (a > 0 || b + 1 < of) {
                let w = r[2] - r[0];
                let left = r[0];
                r[0] = left + w * f64::from(a) / f64::from(of);
                r[2] = left + w * f64::from(b + 1) / f64::from(of);
            }
            let page_index = self.map.pages[page as usize].page_index;
            match out.last_mut() {
                Some(p) if p.page_index == page_index => p.rects.push(r),
                _ => out.push(PageRects { page_index, rects: vec![r] }),
            }
        }
        for p in &mut out {
            p.rects = merge_line_rects(&p.rects);
        }
        out
    }

    /// Byte offset of the found text in its page, as [`crate::pdfmap`] counts it for sort keys.
    pub fn char_offset(&self, found: &Found) -> usize {
        let Some(o) = found.ranges.first().map(|r| self.origin[r.0]) else { return 0 };
        self.map.pages[o.page as usize].words[..o.word as usize]
            .iter()
            .map(|w| w.t.len() + 1)
            .sum()
    }
}

/// Raised when passages are found differently, so saved answers are worked out again.
const VERSION: u32 = 1;

/// Names the question `align` answers: these passages in the map with this stamp.
pub fn stamp(items: &[AlignItem], map: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(format!("{VERSION}\0{map}\0"));
    for i in items {
        h.update(i.key.as_bytes());
        h.update([0]);
        h.update(i.text.as_bytes());
        h.update([1]);
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Aligns passages listed in reading order. Passages that aren't in the PDF are left out.
pub fn align(map: &PdfMap, items: &[AlignItem]) -> Vec<Aligned> {
    let text = PdfText::new(map);
    let squashed: Vec<Vec<char>> = items.iter().map(|i| squash(&i.text)).collect();
    let mut found: Vec<Option<Found>> = Vec::with_capacity(items.len());
    let mut expect = 0usize;
    // Looking the runs up is most of the work and needs nothing from the passages before.
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(8);
    let share = squashed.len().div_ceil(threads).max(32);
    let runs: Vec<Vec<Run>> = std::thread::scope(|s| {
        let parts: Vec<_> = squashed.chunks(share).map(|part| s.spawn(|| part.iter().map(|q| text.runs(q)).collect::<Vec<_>>())).collect();
        parts.into_iter().flat_map(|p| p.join().unwrap()).collect()
    });
    for (q, runs) in squashed.iter().zip(runs) {
        let hit = text
            .chain(q, runs, Some(expect))
            .filter(|f| f.coverage >= 0.5 && (f.coverage >= 0.8 || f.coverage * q.len() as f64 >= 16.0));
        if let Some(f) = &hit {
            // A passage found far off (an abstract repeated in a header) must not drag the rest along.
            let end = f.ranges.last().map_or(expect, |r| r.1);
            if end + 200 >= expect && end < expect + 30_000 {
                expect = end;
            }
        }
        found.push(hit);
    }
    // Short texts ("Method", "Results.") match all over, so look only between their neighbours.
    for i in 0..items.len() {
        if found[i].is_some() || squashed[i].len() < 3 {
            continue;
        }
        let from = found[..i].iter().rev().flatten().next().and_then(|f| f.ranges.last()).map_or(0, |r| r.1);
        let to = found[i + 1..]
            .iter()
            .flatten()
            .next()
            .and_then(|f| f.ranges.first())
            .map(|r| r.0)
            .filter(|&t| t > from)
            .unwrap_or(from + 2_000);
        found[i] = text
            .find_short(&squashed[i], from, to.min(from + 20_000))
            // A figure or footnote placed out of order can put the neighbours the wrong way round.
            .or_else(|| text.find_short(&squashed[i], from.min(to).saturating_sub(4_000), from.max(to) + 4_000));
    }
    items
        .iter()
        .zip(&found)
        .filter_map(|(item, f)| {
            let spans = text.rects(f.as_ref()?);
            (!spans.is_empty()).then(|| Aligned { key: item.key.clone(), spans })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::pdfmap::{PageMap, WordBox};

    /// One page per slice of lines; words are laid out left to right, 10 pt a letter.
    fn map(pages: &[&[&str]]) -> PdfMap {
        PdfMap {
            version: crate::pdfmap::VERSION,
            pages: pages
                .iter()
                .enumerate()
                .map(|(page_index, lines)| PageMap {
                    page_index,
                    width: 612.0,
                    height: 792.0,
                    words: lines
                        .iter()
                        .enumerate()
                        .flat_map(|(li, line)| {
                            let y = 700.0 - 14.0 * li as f64;
                            let mut x = 50.0;
                            line.split(' ')
                                .map(|w| {
                                    let end = x + 5.0 * w.chars().count() as f64;
                                    let b = WordBox { t: w.into(), r: [x, y, end, y + 10.0] };
                                    x = end + 3.0;
                                    b
                                })
                                .collect::<Vec<_>>()
                        })
                        .collect(),
                })
                .collect(),
        }
    }

    fn items(texts: &[&str]) -> Vec<AlignItem> {
        texts.iter().enumerate().map(|(i, t)| AlignItem { key: i.to_string(), text: (*t).into() }).collect()
    }

    #[test]
    fn finds_text_whose_words_the_pdf_broke_apart() {
        let m = map(&[&["Vision T ransformers for Dense Predictio n", "by Ren´e Ranftl at Intel L abs"]]);
        let got = align(&m, &items(&["Vision Transformers for Dense Prediction", "René Ranftl at Intel Labs"]));
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].spans[0].rects.len(), 1);
        assert_eq!(got[0].spans[0].rects[0][1], 700.0);
        assert_eq!(got[1].spans[0].rects[0][1], 686.0);
        assert!(got[1].spans[0].rects[0][0] > 50.0, "leaves out the word before it");
    }

    #[test]
    fn bridges_inline_math_and_hyphenation() {
        let m = map(&[&["We scale the dot products by 1 / √ d k which keeps multi-", "plicative attention stable in practice."]]);
        let got = align(&m, &items(&["We scale the dot products by ⟦M3⟧ which keeps multiplicative attention stable in practice."]));
        assert_eq!(got[0].spans[0].rects.len(), 2);
        assert!(got[0].spans[0].rects[0][2] > 250.0);
    }

    #[test]
    fn splits_a_sentence_over_a_page_break_without_the_footnote() {
        let m = map(&[
            &["The encoder maps an input sequence of symbols", "1 Footnote about equal contribution of authors"],
            &["to a sequence of continuous representations."],
        ]);
        let got = align(&m, &items(&["The encoder maps an input sequence of symbols to a sequence of continuous representations."]));
        let spans = &got[0].spans;
        assert_eq!(spans.len(), 2);
        assert_eq!(spans[0].rects, vec![[50.0, 700.0, spans[0].rects[0][2], 710.0]]);
        assert_eq!(spans[1].page_index, 1);
    }

    #[test]
    fn repeated_and_short_texts_follow_reading_order() {
        let m = map(&[&[
            "Method",
            "The model is trained end to end on data.",
            "Results",
            "The model is trained end to end on data.",
            "Our Method wins everywhere we looked today.",
        ]]);
        let got = align(
            &m,
            &items(&[
                "Method",
                "The model is trained end to end on data.",
                "Results",
                "The model is trained end to end on data.",
                "Our Method wins everywhere we looked today.",
            ]),
        );
        let ys: Vec<f64> = got.iter().map(|a| a.spans[0].rects[0][1]).collect();
        assert_eq!(ys, vec![700.0, 686.0, 672.0, 658.0, 644.0]);
    }

    #[test]
    fn leaves_out_text_that_is_not_in_the_pdf() {
        let m = map(&[&["The model is trained end to end on data."]]);
        assert!(align(&m, &items(&["Entirely different words about cooking pasta", "이 문장은 번역입니다"])).is_empty());
    }
}
