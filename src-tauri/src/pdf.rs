//! Best-effort structure recovery from PDF text.

use crate::layout;
use crate::pdflow::{self, Crop, Item};
use crate::model::{Block, Builder, normalize};
use regex::Regex;
use std::collections::HashSet;
use std::sync::LazyLock;

static NUMBERED_HEADING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?:\d{1,2}(?:\.\d{1,2}){0,3}\.?|[A-H](?:\.\d{1,2}){0,2}\.?|[IVX]{1,5}\.)\s+[A-Z][^.!?]*$",
    )
    .unwrap()
});
static PAGE_NOISE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:\d{1,4}|page \d+( of \d+)?|arXiv:\S+.*)$").unwrap());

const NAMED_HEADINGS: &[&str] = &[
    "abstract",
    "introduction",
    "background",
    "related work",
    "method",
    "methods",
    "results",
    "discussion",
    "conclusion",
    "conclusions",
    "acknowledgments",
    "acknowledgements",
    "references",
    "bibliography",
    "appendix",
];

fn is_reference_heading(s: &str) -> bool {
    let bare = s.trim().trim_end_matches([':', '.']).to_lowercase();
    if matches!(
        bare.as_str(),
        "references" | "bibliography" | "reference list" | "references and notes"
    ) {
        return true;
    }
    // Also match numbered reference headings like `7 References` or `8. Bibliography`.
    let rest = bare
        .split_once(char::is_whitespace)
        .filter(|(prefix, _)| {
            let p = prefix.trim_end_matches('.');
            !p.is_empty() && p.chars().all(|c| c.is_ascii_digit() || matches!(c, 'i' | 'v' | 'x' | 'l' | 'c'))
        })
        .map(|(_, r)| r.trim())
        .unwrap_or("");
    matches!(
        rest,
        "references" | "bibliography" | "reference list" | "references and notes"
    )
}

/// True when a line inside the References section is a genuine post-references section heading
/// (such as `Appendix`, `Supplementary Material`, or `A. Implementation Details`), NOT a numbered
/// bibliography item (`1. Author...`) or author-initial line (`A. Vaswani, ...`).
fn is_post_refs_heading(line: &str) -> Option<u8> {
    let s = line.trim();
    if s.is_empty() || s.len() > 80 {
        return None;
    }
    let bare = s.trim_end_matches(':').to_lowercase();
    if matches!(
        bare.as_str(),
        "appendix" | "supplementary" | "supplementary material" | "acknowledgments" | "acknowledgements"
    ) {
        return Some(2);
    }
    // Reject anything that looks like a bibliography entry (commas, 4-digit years, `[N]`, `N. `).
    if s.starts_with('[')
        || s.contains(',')
        || s.chars().next().is_some_and(|c| c.is_ascii_digit())
    {
        return None;
    }
    if s.split_whitespace().count() <= 8
        && s.len() <= 70
        && (bare.starts_with("appendix ") || bare.starts_with("supplementary "))
    {
        return Some(2);
    }
    None
}

fn heading_level(line: &str) -> Option<u8> {
    let s = line.trim();
    if s.len() > 90 || s.is_empty() {
        return None;
    }
    let bare = s.trim_end_matches(':').to_lowercase();
    if NAMED_HEADINGS.contains(&bare.as_str()) {
        return Some(2);
    }
    if NUMBERED_HEADING.is_match(s) && s.split_whitespace().count() <= 12 {
        let number = s.split_whitespace().next().unwrap_or("");
        let depth = number.trim_end_matches('.').matches('.').count() as u8;
        return Some((2 + depth).min(4));
    }
    None
}

/// Lowercase words that occur unbroken inside a line, used to tell
/// syllable hyphens ("multi-|plicative") from compound hyphens ("sequence-|aligned").
fn vocabulary(text: &str) -> HashSet<String> {
    let mut words = HashSet::new();
    let mut prev_hyphenated = false;
    for line in text.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        // The last token may be the head of a line-broken word, and the first
        // token the tail of one when the previous line ended with '-'.
        let skip = usize::from(prev_hyphenated);
        prev_hyphenated = tokens.last().is_some_and(|t| t.ends_with('-'));
        for token in tokens
            .iter()
            .take(tokens.len().saturating_sub(1))
            .skip(skip)
        {
            let word = token.trim_matches(|c: char| !c.is_alphabetic());
            // Unbroken compounds count too: "task-specific" elsewhere in the paper says the
            // hyphen in "task-|specific" is real.
            let compound = word.contains('-') && word.split('-').all(|p| p.len() >= 2);
            if word.len() >= 3
                && word
                    .chars()
                    .all(|c| c.is_alphabetic() || (compound && c == '-'))
            {
                words.insert(word.to_lowercase());
            }
        }
    }
    words
}

fn alpha_prefix(s: &str) -> String {
    s.chars()
        .take_while(|c| c.is_alphabetic())
        .collect::<String>()
        .to_lowercase()
}

/// Joins wrapped lines, removing end-of-line hyphenation before a lowercase continuation.
fn join_lines(lines: &[&str], vocab: &HashSet<String>) -> String {
    let mut out = String::new();
    for line in lines {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let hyphenated = out.ends_with('-') && !out.ends_with("--");
        let lower_next = line.chars().next().is_some_and(|c| c.is_lowercase());
        let next_word = line.split_whitespace().next().unwrap_or("");
        let compound = hyphenated && {
            // `out` ends with the one-byte '-', so this slice is on a char boundary.
            let left = out[..out.len() - 1]
                .rsplit(|c: char| !c.is_alphabetic())
                .next()
                .unwrap_or("")
                .to_lowercase();
            let right = alpha_prefix(next_word);
            // A whole word on the left whose join with the right never occurs
            // elsewhere ("sequence-|aligned") is a compound, not a split syllable.
            vocab.contains(&format!("{left}-{right}"))
                || left.len() >= 4
                    && right.len() >= 4
                    && vocab.contains(&left)
                    && !vocab.contains(&format!("{left}{right}"))
        };
        // A capital or a digit after the hyphen starts the second part of a name
        // ("Llama-|Guard", "GPT-|4", "Qwen2.5-|7B"), never a split syllable.
        let upper_next = line
            .chars()
            .next()
            .is_some_and(|c| c.is_uppercase() || c.is_ascii_digit());
        if hyphenated && (upper_next || (lower_next && (next_word.contains('-') || compound))) {
            // "English-" + "to-German", "sequence-" + "aligned": the hyphen belongs to the word.
        } else if hyphenated && lower_next {
            out.pop();
        } else if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(line);
    }
    normalize(&out)
}

/// Short, numeric, or symbol-heavy lines usually come from tables and diagrams.
fn looks_tabular(lines: &[&str]) -> bool {
    if lines.len() < 3 {
        return false;
    }
    let avg = lines
        .iter()
        .map(|l| l.trim().chars().count())
        .sum::<usize>()
        / lines.len();
    let text: String = lines.concat();
    let letters = text.chars().filter(|c| c.is_alphabetic()).count();
    let total = text.chars().filter(|c| !c.is_whitespace()).count().max(1);
    avg < 20 || letters * 100 / total < 50
}

fn looks_like_title(s: &str) -> bool {
    let words = s.split_whitespace().count();
    (2..=25).contains(&words) && s.len() <= 200 && !s.contains('@') && !s.ends_with('.')
}

/// Splits plain text into chunks at blank lines, dropping page numbers and starting a new chunk
/// at a heading that follows a finished sentence.
fn text_chunks(text: &str) -> Vec<Vec<&str>> {
    let mut chunks = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    for line in text.lines() {
        if line.trim().is_empty() {
            if !current.is_empty() {
                chunks.push(std::mem::take(&mut current));
            }
        } else {
            push_line(&mut chunks, &mut current, line);
        }
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

fn push_line<'a>(chunks: &mut Vec<Vec<&'a str>>, current: &mut Vec<&'a str>, line: &'a str) {
    if PAGE_NOISE.is_match(line.trim()) {
        return;
    }
    // A heading can follow the previous paragraph without a blank line.
    let after_sentence = current
        .last()
        .is_some_and(|l| l.trim_end().ends_with(['.', ':', ')', ']']) || l.contains("arXiv:"));
    if after_sentence && heading_level(line).is_some() {
        chunks.push(std::mem::take(current));
    }
    current.push(line);
}

pub fn structure(text: &str) -> Builder {
    let text = text.replace('\u{c}', "\n\n").replace("\r\n", "\n");
    assemble(Builder::default(), &vocabulary(&text), text_chunks(&text))
}

fn assemble(mut b: Builder, vocab: &HashSet<String>, chunks: Vec<Vec<&str>>) -> Builder {
    let mut in_front =
        chunks.iter().any(|lines| lines[0].trim().trim_end_matches(':').eq_ignore_ascii_case("abstract"));
    let mut in_refs = false;
    for lines in chunks {
        // A heading often sits on the first line of a block followed by body text.
        let first = lines[0].trim();
        let mut body = &lines[..];
        let is_abstract = first.trim_end_matches(':').eq_ignore_ascii_case("abstract");
        // Front matter (title, authors, affiliations) has no section headings before the abstract.
        // Inside References, never let numbered bibliography entries (`1. Author...`) or author
        // initials (`A. Vaswani, ...`) be misclassified as section headings.
        let level = if in_front && !is_abstract {
            None
        } else if in_refs {
            is_post_refs_heading(first)
        } else {
            heading_level(first)
        };
        if let Some(level) = level {
            in_front = false;
            b.heading(level, first);
            in_refs = is_reference_heading(first);
            body = &lines[1..];
            if body.is_empty() {
                continue;
            }
        }
        let joined = join_lines(body, vocab);
        if in_front {
            if b.title.is_empty() && looks_like_title(&joined) {
                b.title = joined.clone();
                b.heading(1, &joined);
            } else {
                b.fixed(&joined, false);
            }
        } else if in_refs || looks_tabular(body) {
            b.fixed(&joined, false);
        } else {
            b.para(&joined);
        }
    }
    b
}

/// Lenient fallback when `structure()` classifies every chunk as front matter or tabular
/// (e.g. short-line slide decks, CJK/symbol-dense PDFs, or PDFs with unusual formatting).
fn structure_lenient(text: &str) -> Builder {
    let text = text.replace('\u{c}', "\n\n").replace("\r\n", "\n");
    let mut b = Builder::default();
    let mut para_lines: Vec<&str> = Vec::new();
    let flush = |b: &mut Builder, lines: &mut Vec<&str>| {
        if lines.is_empty() {
            return;
        }
        let joined = lines
            .iter()
            .map(|l| l.trim())
            .filter(|l| !l.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        lines.clear();
        let norm = normalize(&joined);
        if norm.is_empty() {
            return;
        }
        if b.title.is_empty() && looks_like_title(&norm) {
            b.title = norm.clone();
            b.heading(1, &norm);
        } else if is_reference_heading(&norm) {
            b.heading(2, &norm);
        } else {
            b.para(&norm);
        }
    };
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            flush(&mut b, &mut para_lines);
        } else if !PAGE_NOISE.is_match(trimmed) {
            para_lines.push(trimmed);
            if para_lines.len() >= 12 {
                flush(&mut b, &mut para_lines);
            }
        }
    }
    flush(&mut b, &mut para_lines);
    b
}

/// A paper read from positioned text: its blocks, where its words are, and the parts of pages that
/// become pictures (by block index).
struct Read {
    builder: Builder,
    map: crate::pdfmap::PdfMap,
    crops: Vec<(usize, Crop)>,
}

fn assemble_from_pages(pages: Vec<layout::Page>, outline: &[crate::pdfread::OutlineEntry]) -> Option<Read> {
    let map = crate::pdfmap::from_pages(&pages);
    let mut b = Builder::default();
    let items = pdflow::items(pages, outline, &mut b);
    let mut text = String::new();
    for lines in items.iter().filter_map(|i| match i {
        Item::Para(l) | Item::Note(l) | Item::Front(l) => Some(l),
        Item::Figure { caption, .. } | Item::Table { caption, .. } => Some(caption),
        _ => None,
    }) {
        lines.iter().for_each(|l| text.extend([l, "\n"]));
        text.push('\n');
    }
    let vocab = vocabulary(&text);
    let join = |lines: &[String]| join_lines(&lines.iter().map(String::as_str).collect::<Vec<_>>(), &vocab);
    let mut crops = Vec::new();
    let mut in_refs = false;
    for item in items {
        let at = b.blocks.len();
        match item {
            Item::Title(t) if b.title.is_empty() => {
                b.title = normalize(&t);
                b.heading(1, &t);
            }
            Item::Title(t) => b.fixed(&t, false),
            Item::Front(l) => b.fixed(&join(&l), false),
            Item::Heading(level, l) => {
                let text = join(&l);
                in_refs = is_reference_heading(&text);
                b.heading(level, &text);
            }
            Item::Para(l) if in_refs || looks_tabular(&l.iter().map(String::as_str).collect::<Vec<_>>()) => {
                b.fixed(&join(&l), false)
            }
            Item::Para(l) => b.para(&join(&l)),
            Item::Note(l) => b.para(&join(&l)),
            Item::Block(block) => b.blocks.push(block),
            Item::Figure { crop, caption } => {
                crops.push((at, crop));
                let caption = b.unit(&join(&caption));
                b.blocks.push(Block::Figure { images: Vec::new(), caption });
            }
            Item::Table { rows, caption, .. } => {
                let caption = b.unit(&join(&caption));
                b.blocks.push(Block::Table { caption, rows });
            }
            Item::Equation { tex, crop } => {
                crops.extend(crop.map(|c| (at, c)));
                b.blocks.push(Block::Equation { tex: vec![normalize(&tex)], image: None, read: false });
            }
        }
    }
    (b.translatable_count() > 0).then_some(Read { builder: b, map, crops })
}

/// Reads the PDF from the positions of its characters (see [`crate::pdfread`]). `None` when that
/// finds no text or fails.
fn from_layout(bytes: &[u8]) -> Option<Candidate> {
    std::panic::catch_unwind(|| {
        let text = crate::pdfread::read(bytes).ok()?;
        let unknown = text.unknown as f32 / text.total.max(1) as f32;
        let read = assemble_from_pages(text.pages, &text.outline)?;
        let mut c = Candidate::new(read.builder, Some(read.map), read.crops);
        // Characters the PDF gives no meaning for are missing from the text.
        c.quality = (c.quality - 4. * (unknown - 0.01).max(0.)).max(0.);
        Some(c)
    })
    .ok()
    .flatten()
}

/// Draws the figures, and the equations that TeX can't hold, from the PDF's pages.
fn draw(bytes: &[u8], b: &mut Builder, crops: &[(usize, Crop)]) {
    use base64::Engine;
    let Some(r) = (!crops.is_empty()).then(|| crate::pdfkit::Renderer::new(bytes)).flatten() else { return };
    let url = |kind: &str, bytes: Vec<u8>| {
        format!("data:image/{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
    };
    for (at, c) in crops {
        let area = [c.area.x0 - 2., c.area.y0, c.area.x1 + 2., c.area.y1];
        match &mut b.blocks[*at] {
            Block::Figure { images, .. } => images.extend(r.crop(c.page, area, 2.4, false).map(|i| url("jpeg", i))),
            Block::Equation { image, .. } => *image = r.crop(c.page, area, 3., true).map(|i| url("png", i)),
            _ => {}
        }
    }
}

/// Goes up when papers made from a PDF come out clearly better than before.
pub const READER: u32 = 3;

pub fn parse(bytes: &[u8]) -> Result<Builder, String> {
    Ok(parse_with_map(bytes)?.0)
}

/// Prose text of a parsed paper (translatable units plus static text), for quality checks.
fn plain_of(b: &Builder) -> String {
    let mut out = String::new();
    for blk in &b.blocks {
        match blk {
            Block::Heading { unit, .. } | Block::Para { unit } => {
                for s in &unit.sentences {
                    out.push_str(s);
                    out.push(' ');
                }
            }
            Block::Static { text, code: false } => {
                out.push_str(text);
                out.push(' ');
            }
            _ => {}
        }
    }
    out
}

/// How readable extracted text looks, from 0 (garbage) to 1. Broken font maps show up as
/// private-use glyphs or symbol soup, and lost word spacing as very long "words".
fn text_quality(text: &str) -> f32 {
    let mut total = 0usize;
    let mut bad = 0usize;
    for c in text.chars().filter(|c| !c.is_whitespace()) {
        total += 1;
        let odd = matches!(c, '\u{E000}'..='\u{F8FF}' | '\u{F0000}'..='\u{10FFFF}')
            || (!c.is_alphanumeric() && !c.is_ascii_punctuation() && !"–—‘’“”•·…°±×÷≤≥≈∞∑∏∫√∂∇∈∉⊂⊆∪∩→←↔⇒⇔αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ⟦⟧€£¥§¶†‡′″‰№™©®".contains(c));
        if odd {
            bad += 1;
        }
    }
    if total < 200 {
        return if total == 0 { 0.0 } else { 0.5 };
    }
    let words: Vec<&str> = text.split_whitespace().collect();
    let long = words.iter().filter(|w| w.chars().count() > 28 && !w.contains("://")).count();
    let odd_ratio = bad as f32 / total as f32;
    let long_ratio = long as f32 / words.len().max(1) as f32;
    (1.0 - odd_ratio * 4.0 - long_ratio * 6.0).clamp(0.0, 1.0)
}

struct Candidate {
    builder: Builder,
    map: Option<crate::pdfmap::PdfMap>,
    crops: Vec<(usize, Crop)>,
    quality: f32,
    chars: usize,
}

impl Candidate {
    fn new(builder: Builder, map: Option<crate::pdfmap::PdfMap>, crops: Vec<(usize, Crop)>) -> Self {
        let text = plain_of(&builder);
        Candidate { quality: text_quality(&text), chars: text.chars().filter(|c| !c.is_whitespace()).count(), builder, map, crops }
    }
    /// Readable text wins; between similarly readable results the one that kept more text does.
    fn beats(&self, other: &Candidate) -> bool {
        if (self.quality - other.quality).abs() > 0.08 {
            return self.quality > other.quality;
        }
        self.chars as f32 > other.chars as f32 * 1.6
    }
}

fn pdfkit_candidate(bytes: &[u8]) -> Option<Candidate> {
    let extracted = crate::pdfkit::extract(bytes)?;
    let map = crate::pdfmap::from_pages(&extracted.pages);
    let has_words = map.pages.iter().any(|p| !p.words.is_empty());
    let plain = extracted.plain_text.clone();
    if let Some(r) = std::panic::catch_unwind(move || assemble_from_pages(extracted.pages, &[])).ok().flatten() {
        return Some(Candidate::new(r.builder, Some(r.map), r.crops));
    }
    if plain.trim().is_empty() {
        return None;
    }
    let b = std::panic::catch_unwind(|| {
        let b = structure(&plain);
        if b.translatable_count() > 0 { b } else { structure_lenient(&plain) }
    })
    .ok()?;
    (b.translatable_count() > 0).then(|| Candidate::new(b, has_words.then_some(map), Vec::new()))
}

fn looks_encrypted(bytes: &[u8]) -> bool {
    let tail = &bytes[bytes.len().saturating_sub(4096)..];
    let head = &bytes[..bytes.len().min(4096)];
    [tail, head].iter().any(|part| part.windows(8).any(|w| w == b"/Encrypt"))
}

/// Parses a PDF into OpenPaper blocks and also returns its PDF word coordinate map (when layout
/// extraction succeeded) for Zotero annotation positioning.
///
/// The reader in [`crate::pdfread`] knows the page best. When what it finds looks damaged (fonts
/// without a character map, or far less text than the pages hold) Apple's PDFKit, which guesses
/// characters from the fonts themselves, is tried too and the more readable result wins.
pub fn parse_with_map(bytes: &[u8]) -> Result<(Builder, Option<crate::pdfmap::PdfMap>), String> {
    if bytes.len() < 5 || !bytes[..bytes.len().min(1024)].windows(5).any(|w| w == b"%PDF-") {
        return Err("This file isn't a PDF".into());
    }
    let mut best = from_layout(bytes);
    let pages = best.as_ref().and_then(|c| c.map.as_ref()).map_or(0, |m| m.pages.len());
    let good = best.as_ref().is_some_and(|c| c.quality >= 0.9 && (c.chars >= pages * 300 || c.chars >= 20_000));
    if !good {
        if let Some(k) = pdfkit_candidate(bytes) {
            if best.as_ref().is_none_or(|b| k.beats(b)) {
                best = Some(k);
            }
        }
    }
    let Some(mut c) = best else {
        return Err(if looks_encrypted(bytes) {
            "This PDF is password-protected or encrypted. Open it in Preview, export an unlocked copy, and try again"
        } else {
            "No text found in the PDF (it may be a scan)"
        }
        .into());
    };
    draw(bytes, &mut c.builder, &c.crops);
    c.builder.reader = READER;
    Ok((c.builder, c.map))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "Provided permission text.\n\nA Great Paper Title\n\nJane Doe\njane@x.org\n\nAbstract\n\nWe propose a new and simple training\nmethod. It is both multi-\nplicative and remarkably fast.\n\n1 Introduction\n\nDeep learning is popular on large clusters with\n8 GPUs. It works well for most of the tasks that\nwe evaluated in this paper.\n3.1 Setup Details\nWe train on data.\n\nReferences\n\n[1] A. Author. Some book. 2020.\n";

    #[test]
    fn the_app_knows_the_version_of_the_reader() {
        assert!(include_str!("../../src/api.ts").contains(&format!("const PDF_READER = {READER}\n")));
    }

    #[test]
    fn recovers_headings_front_matter_and_references() {
        let b = structure(SAMPLE);
        assert_eq!(b.title, "A Great Paper Title");
        let view: Vec<String> = b
            .blocks
            .iter()
            .map(|b| match b {
                Block::Heading { level, unit } => format!("h{level}:{}", unit.sentences.join("|")),
                Block::Para { unit } => format!("p:{}", unit.sentences.join("|")),
                Block::Static { text, .. } => format!("s:{text}"),
                _ => "?".into(),
            })
            .collect();
        assert_eq!(
            view,
            vec![
                "s:Provided permission text.",
                "h1:A Great Paper Title",
                "s:Jane Doe jane@x.org",
                "h2:Abstract",
                "p:We propose a new and simple training method.|It is both multiplicative and remarkably fast.",
                "h2:1 Introduction",
                "p:Deep learning is popular on large clusters with 8 GPUs.|It works well for most of the tasks that we evaluated in this paper.",
                "h3:3.1 Setup Details",
                "p:We train on data.",
                "h2:References",
                "s:[1] A. Author. Some book. 2020.",
            ]
        );
    }

    #[test]
    fn keeps_compound_hyphens() {
        let none = HashSet::new();
        assert_eq!(
            join_lines(&["English-", "to-German"], &none),
            "English-to-German"
        );
        assert_eq!(
            join_lines(&["multi-", "plicative"], &none),
            "multiplicative"
        );
        let vocab = vocabulary(
            "the sequence of tokens and\naligned with each other\nthe se-\nquence again\n",
        );
        assert!(!vocab.contains("quence"));
        assert_eq!(
            join_lines(&["of sequence-", "aligned RNNs"], &vocab),
            "of sequence-aligned RNNs"
        );
        assert_eq!(join_lines(&["the se-", "quence"], &vocab), "the sequence");
        assert_eq!(
            join_lines(&["Ashish Vaswani∗", "Google"], &vocab),
            "Ashish Vaswani∗ Google"
        );
        assert_eq!(
            join_lines(&["WMT English-", "German"], &none),
            "WMT English-German"
        );
        assert_eq!(
            join_lines(&["Llama-", "Guard uses"], &none),
            "Llama-Guard uses"
        );
        assert_eq!(join_lines(&["Qwen2.5-", "7B"], &none), "Qwen2.5-7B");
        let vocab = vocabulary("a task-specific head here\nand more text\n");
        assert_eq!(
            join_lines(&["a task-", "specific head"], &vocab),
            "a task-specific head"
        );
    }

    #[test]
    fn quality_flags_broken_font_maps_and_lost_spacing() {
        let good = "The model learns a representation of each token and attends to the others. ".repeat(10);
        assert!(text_quality(&good) > 0.95);
        let pua: String = good.chars().map(|c| if c.is_alphabetic() { '\u{E021}' } else { c }).collect();
        assert!(text_quality(&pua) < 0.3);
        let glued = "Themodellearnsarepresentationofeachtokenandattendstotheothers ".repeat(10);
        assert!(text_quality(&glued) < 0.5);
    }

    #[test]
    fn rejects_files_that_are_not_pdfs() {
        assert!(parse_with_map(b"<html><body>Not found</body></html>").is_err());
    }

    #[test]
    fn lenient_structure_recovers_short_line_pdfs() {
        let short_lines = "Slide One\nIntro text\n10 20 30\nModel A\nAccuracy 95%\nConclusion\n";
        let b = structure_lenient(short_lines);
        assert!(b.translatable_count() > 0);
    }

    #[test]
    fn numbered_and_initial_references_stay_static_inside_refs() {
        let sample = "A Great Paper\n\nAbstract\n\nWe test references.\n\n1 Introduction\n\nSee [1] and [2].\n\n7 References\n\n1. A. Vaswani, N. Shazeer,\nAttention Is All You Need, 2017.\n\n2. B. Mildenhall, P. Srinivasan,\nNeRF: Representing Scenes, 2020.\n";
        let b = structure(sample);
        let refs_idx = b
            .blocks
            .iter()
            .position(|blk| matches!(blk, Block::Heading { unit, .. } if unit.sentences[0].contains("References")))
            .expect("References heading present");
        let after = &b.blocks[refs_idx + 1..];
        assert_eq!(after.len(), 2);
        assert!(after.iter().all(|blk| matches!(blk, Block::Static { code: false, .. })));
    }
}
