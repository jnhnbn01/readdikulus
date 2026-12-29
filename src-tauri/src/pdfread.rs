//! Reads the pages of a PDF: every character with its exact position, size and font style, where
//! pictures, drawings and rules are, and the PDF's own outline.
//!
//! This interprets the page's drawing instructions itself, so it knows what plain text extraction
//! loses: which text belongs to a figure, which line is bold, where a table's rules run. A broken
//! font or picture costs only its own text, never the page.

use crate::layout::{Glyph, Graphic, GraphicKind, Page, style};
use crate::pdfsymbol::{self, Drawn};
use lopdf::content::Content;
use lopdf::{Dictionary, Document, Object, ObjectId, Stream};
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::LazyLock;

/// A PDF's pages and outline.
#[derive(Default)]
pub struct PdfText {
    pub pages: Vec<Page>,
    pub outline: Vec<OutlineEntry>,
    /// Characters whose meaning the PDF doesn't say, out of `total`.
    pub unknown: usize,
    pub total: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct OutlineEntry {
    pub title: String,
    /// 1 for a top-level entry.
    pub level: u8,
}

const CANT_READ: &str = "Can't read this PDF (it may be encrypted or damaged)";

pub fn read(bytes: &[u8]) -> Result<PdfText, String> {
    let mut doc = Document::load_mem(bytes).map_err(|_| CANT_READ.to_string())?;
    if doc.is_encrypted() {
        doc.decrypt("").map_err(|_| CANT_READ.to_string())?;
    }
    let mut out = PdfText { outline: outline(&doc), ..Default::default() };
    let mut fonts: HashMap<ObjectId, Rc<Font>> = HashMap::new();
    for (_, page_id) in doc.get_pages() {
        let mut r = PageReader::new(&doc, page_id, &mut fonts);
        r.run(page_id);
        out.unknown += r.unknown;
        out.total += r.page.glyphs.len();
        out.pages.push(r.finish());
    }
    Ok(out)
}

// ---- Glyph names, encodings and standard font widths ---------------------------------------

#[derive(Default)]
struct Tables {
    names: HashMap<&'static str, String>,
    encodings: HashMap<&'static str, Vec<&'static str>>,
    widths: HashMap<&'static str, HashMap<&'static str, f64>>,
}

static TABLES: LazyLock<Tables> = LazyLock::new(|| {
    let mut t = Tables::default();
    let mut section = "";
    for line in include_str!("pdf_glyphs.txt").lines() {
        if line.starts_with('#') {
            continue;
        }
        if let Some(s) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            section = s;
        } else if section == "names" {
            if let Some((name, codes)) = line.split_once(' ') {
                let text = codes
                    .split(' ')
                    .filter_map(|c| u32::from_str_radix(c, 16).ok().and_then(char::from_u32))
                    .collect();
                t.names.insert(name, text);
            }
        } else if let Some(e) = section.strip_prefix("enc ") {
            t.encodings.insert(e, line.split(' ').collect());
        } else if let Some(f) = section.strip_prefix("width ") {
            let widths = line
                .split(' ')
                .filter_map(|p| p.split_once(':'))
                .filter_map(|(n, w)| Some((n, w.parse().ok()?)))
                .collect();
            t.widths.insert(f, widths);
        }
    }
    t
});

/// The text a glyph name stands for (`fi`, `summationdisplay`, `uni03B1`, `a.sc`, `f_f_i`).
fn name_text(name: &str) -> Option<String> {
    if let Some(t) = TABLES.names.get(name) {
        return Some(accent_form(t));
    }
    if let Some((base, _)) = name.split_once('.').filter(|(b, _)| !b.is_empty()) {
        return name_text(base);
    }
    if name.contains('_') {
        return name.split('_').map(name_text).collect();
    }
    let hex = name.strip_prefix("uni").or_else(|| name.strip_prefix('u'))?;
    if !(4..=6).contains(&hex.len()) {
        return None;
    }
    char::from_u32(u32::from_str_radix(hex, 16).ok()?).map(String::from)
}

/// Combining accents that fonts draw as glyphs of their own, as the spacing accents that
/// `layout` folds into the letter below.
fn accent_form(t: &str) -> String {
    match t {
        "\u{302}" => "ˆ",
        "\u{303}" => "˜",
        "\u{304}" | "\u{305}" => "¯",
        "\u{307}" => "˙",
        "\u{308}" => "¨",
        "\u{301}" => "´",
        "\u{300}" => "`",
        "\u{338}" => "/",
        t => t,
    }
    .to_string()
}

// ---- Objects ---------------------------------------------------------------------------------

fn deref<'a>(doc: &'a Document, o: &'a Object) -> Option<&'a Object> {
    doc.dereference(o).ok().map(|(_, o)| o)
}

fn entry<'a>(doc: &'a Document, d: &'a Dictionary, key: &[u8]) -> Option<&'a Object> {
    deref(doc, d.get(key).ok()?)
}

fn dict<'a>(doc: &'a Document, d: &'a Dictionary, key: &[u8]) -> Option<&'a Dictionary> {
    match entry(doc, d, key)? {
        Object::Dictionary(d) => Some(d),
        Object::Stream(s) => Some(&s.dict),
        _ => None,
    }
}

fn num(o: &Object) -> Option<f64> {
    match o {
        Object::Integer(i) => Some(*i as f64),
        Object::Real(f) => Some(f64::from(*f)),
        _ => None,
    }
}

fn numbers(doc: &Document, d: &Dictionary, key: &[u8]) -> Option<Vec<f64>> {
    let a = entry(doc, d, key)?.as_array().ok()?;
    a.iter().map(|o| num(deref(doc, o)?)).collect()
}

fn number(doc: &Document, d: &Dictionary, key: &[u8]) -> Option<f64> {
    num(entry(doc, d, key)?)
}

fn name(doc: &Document, d: &Dictionary, key: &[u8]) -> Option<String> {
    let n = entry(doc, d, key)?.as_name().ok()?;
    Some(String::from_utf8_lossy(n).into_owned())
}

fn contents(s: &Stream) -> Vec<u8> {
    s.decompressed_content().unwrap_or_else(|_| s.content.clone())
}

fn utf16(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes.chunks(2).map(|c| c.iter().fold(0, |n, b| n << 8 | u16::from(*b))).collect();
    String::from_utf16_lossy(&units)
}

fn text_string(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(b"\xfe\xff") {
        utf16(rest)
    } else if let Some(rest) = bytes.strip_prefix(b"\xef\xbb\xbf") {
        String::from_utf8_lossy(rest).into_owned()
    } else {
        String::from_utf8(bytes.to_vec()).unwrap_or_else(|_| bytes.iter().map(|b| *b as char).collect())
    }
}

/// The titles of the PDF's bookmarks, in order. LaTeX papers list every section here.
fn outline(doc: &Document) -> Vec<OutlineEntry> {
    let mut out = Vec::new();
    let first = doc
        .catalog()
        .ok()
        .and_then(|c| dict(doc, c, b"Outlines"))
        .and_then(|o| o.get(b"First").ok()?.as_reference().ok());
    let mut stack: Vec<(ObjectId, u8)> = first.map(|f| (f, 1)).into_iter().collect();
    let mut seen = std::collections::HashSet::new();
    while let Some((id, level)) = stack.pop() {
        if !seen.insert(id) || out.len() > 2000 {
            continue;
        }
        let Ok(item) = doc.get_dictionary(id) else { continue };
        if let Some(Object::String(s, _)) = entry(doc, item, b"Title") {
            let title = crate::model::normalize(&text_string(s));
            if !title.is_empty() {
                out.push(OutlineEntry { title, level });
            }
        }
        if let Ok(next) = item.get(b"Next").and_then(Object::as_reference) {
            stack.push((next, level));
        }
        if let Ok(child) = item.get(b"First").and_then(Object::as_reference) {
            stack.push((child, level + 1));
        }
    }
    out
}

// ---- CMaps -----------------------------------------------------------------------------------

#[derive(Debug)]
enum Tok {
    Hex(Vec<u8>),
    Int(i64),
    Open,
    Close,
    Word(String),
}

fn cmap_tokens(src: &[u8]) -> Vec<Tok> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < src.len() {
        match src[i] {
            b'%' => {
                while i < src.len() && src[i] != b'\n' && src[i] != b'\r' {
                    i += 1;
                }
            }
            b'<' if src.get(i + 1) == Some(&b'<') => i += 2,
            b'>' => i += 1,
            b'<' => {
                let end = src[i..].iter().position(|b| *b == b'>').map_or(src.len(), |n| i + n);
                let mut digits: Vec<u8> = src[i + 1..end]
                    .iter()
                    .filter_map(|b| (*b as char).to_digit(16).map(|d| d as u8))
                    .collect();
                if digits.len() % 2 == 1 {
                    digits.push(0);
                }
                out.push(Tok::Hex(digits.chunks(2).map(|c| c[0] << 4 | c[1]).collect()));
                i = end + 1;
            }
            b'[' => {
                out.push(Tok::Open);
                i += 1;
            }
            b']' => {
                out.push(Tok::Close);
                i += 1;
            }
            b if b.is_ascii_whitespace() || matches!(b, 0 | b'(' | b')' | b'{' | b'}') => i += 1,
            _ => {
                let start = i;
                i += 1;
                while i < src.len() && !src[i].is_ascii_whitespace() && !b"<>[](){}%/\0".contains(&src[i]) {
                    i += 1;
                }
                let w = String::from_utf8_lossy(&src[start..i]).into_owned();
                out.push(w.parse().map_or_else(|_| Tok::Word(w), Tok::Int));
            }
        }
    }
    out
}

fn code(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0, |n, b| n << 8 | u32::from(*b))
}

#[derive(Default, Debug)]
struct CMap {
    /// Byte length and range of the character codes.
    space: Vec<(usize, u32, u32)>,
    text: HashMap<u32, String>,
    cids: Vec<(u32, u32, u32)>,
}

fn cmap(src: &[u8]) -> CMap {
    let toks = cmap_tokens(src);
    let mut out = CMap::default();
    let mut i = 0;
    while i < toks.len() {
        let Tok::Word(w) = &toks[i] else {
            i += 1;
            continue;
        };
        i += 1;
        match w.as_str() {
            "begincodespacerange" => {
                while let (Some(Tok::Hex(a)), Some(Tok::Hex(b))) = (toks.get(i), toks.get(i + 1)) {
                    out.space.push((a.len(), code(a), code(b)));
                    i += 2;
                }
            }
            "beginbfchar" => {
                while let (Some(Tok::Hex(a)), Some(Tok::Hex(b))) = (toks.get(i), toks.get(i + 1)) {
                    out.text.insert(code(a), utf16(b));
                    i += 2;
                }
            }
            "beginbfrange" => {
                while let (Some(Tok::Hex(a)), Some(Tok::Hex(b))) = (toks.get(i), toks.get(i + 1)) {
                    let (lo, hi) = (code(a), code(b).min(code(a).saturating_add(0xffff)));
                    i += 2;
                    match toks.get(i) {
                        Some(Tok::Hex(start)) => {
                            // Only the last character counts up.
                            let units: Vec<u16> =
                                start.chunks(2).map(|c| c.iter().fold(0, |n, b| n << 8 | u16::from(*b))).collect();
                            for c in lo..=hi {
                                let mut u = units.clone();
                                if let Some(l) = u.last_mut() {
                                    *l = l.wrapping_add((c - lo) as u16);
                                }
                                out.text.insert(c, String::from_utf16_lossy(&u));
                            }
                            i += 1;
                        }
                        Some(Tok::Open) => {
                            i += 1;
                            let mut c = lo;
                            while let Some(Tok::Hex(t)) = toks.get(i) {
                                out.text.insert(c, utf16(t));
                                c += 1;
                                i += 1;
                            }
                            i += 1;
                        }
                        _ => break,
                    }
                }
            }
            "begincidrange" => {
                while let (Some(Tok::Hex(a)), Some(Tok::Hex(b)), Some(Tok::Int(c))) =
                    (toks.get(i), toks.get(i + 1), toks.get(i + 2))
                {
                    out.cids.push((code(a), code(b), *c as u32));
                    i += 3;
                }
            }
            "begincidchar" => {
                while let (Some(Tok::Hex(a)), Some(Tok::Int(c))) = (toks.get(i), toks.get(i + 1)) {
                    out.cids.push((code(a), code(a), *c as u32));
                    i += 2;
                }
            }
            _ => {}
        }
    }
    out
}

// ---- Fonts -----------------------------------------------------------------------------------

struct Font {
    /// Two or more bytes a character (Type0); the byte lengths are in `codes`.
    wide: bool,
    codes: CMap,
    to_unicode: HashMap<u32, String>,
    /// Text by character code, from glyph names (simple fonts).
    named: HashMap<u32, String>,
    /// Character codes that are UTF-16 themselves.
    unicode_codes: bool,
    widths: HashMap<u32, f64>,
    default_width: f64,
    /// Type3 fonts have their own unit (`FontMatrix`); 0.001 otherwise.
    unit: f64,
    style: u8,
}

impl Font {
    fn new(doc: &Document, f: &Dictionary) -> Font {
        let subtype = name(doc, f, b"Subtype").unwrap_or_default();
        let base = name(doc, f, b"BaseFont").unwrap_or_default();
        let to_unicode = match entry(doc, f, b"ToUnicode") {
            Some(Object::Stream(s)) => cmap(&contents(s)).text,
            _ => HashMap::new(),
        };
        let mut font = Font {
            wide: subtype == "Type0",
            codes: CMap::default(),
            to_unicode,
            named: HashMap::new(),
            unicode_codes: false,
            widths: HashMap::new(),
            default_width: 0.,
            unit: 0.001,
            style: 0,
        };
        let descendant = entry(doc, f, b"DescendantFonts")
            .and_then(|a| deref(doc, a.as_array().ok()?.first()?)?.as_dict().ok());
        let descriptor = dict(doc, descendant.unwrap_or(f), b"FontDescriptor");
        font.style = font_style(doc, &base, descriptor);
        if font.wide {
            font.read_wide(doc, f, descendant);
        } else {
            font.read_simple(doc, f, &subtype, &base, descriptor);
        }
        font
    }

    fn read_wide(&mut self, doc: &Document, f: &Dictionary, descendant: Option<&Dictionary>) {
        match entry(doc, f, b"Encoding") {
            Some(Object::Stream(s)) => self.codes = cmap(&contents(s)),
            Some(Object::Name(n)) => {
                let n = String::from_utf8_lossy(n);
                self.unicode_codes = n.contains("UCS2") || n.contains("UTF16");
            }
            _ => {}
        }
        let Some(d) = descendant else { return };
        self.default_width = number(doc, d, b"DW").unwrap_or(1000.);
        let Some(w) = entry(doc, d, b"W").and_then(|w| w.as_array().ok()) else { return };
        let mut i = 0;
        while i + 1 < w.len() {
            let (Some(first), Some(next)) = (deref(doc, &w[i]).and_then(num), deref(doc, &w[i + 1])) else { break };
            let first = first as u32;
            if let Object::Array(list) = next {
                for (k, v) in list.iter().enumerate() {
                    if let Some(v) = deref(doc, v).and_then(num) {
                        self.widths.insert(first + k as u32, v);
                    }
                }
                i += 2;
            } else {
                let (Some(last), Some(v)) = (num(next), w.get(i + 2).and_then(|o| num(deref(doc, o)?))) else { break };
                for c in first..=(last as u32).min(first.saturating_add(0xffff)) {
                    self.widths.insert(c, v);
                }
                i += 3;
            }
        }
    }

    fn read_simple(&mut self, doc: &Document, f: &Dictionary, subtype: &str, base: &str, desc: Option<&Dictionary>) {
        let plain = base.split_once('+').map_or(base, |(_, b)| b);
        let mut names: HashMap<u32, String> = HashMap::new();
        let add_table = |names: &mut HashMap<u32, String>, table: &str| {
            for (c, n) in TABLES.encodings[table].iter().enumerate().filter(|(_, n)| **n != "-") {
                names.insert(c as u32, n.to_string());
            }
        };
        let table = |n: &str| match n {
            "MacRomanEncoding" => Some("mac"),
            "WinAnsiEncoding" => Some("win"),
            "MacExpertEncoding" => Some("expert"),
            "StandardEncoding" => Some("standard"),
            _ => None,
        };
        let encoding = entry(doc, f, b"Encoding");
        let base_encoding = match encoding {
            Some(Object::Name(n)) => table(&String::from_utf8_lossy(n)),
            Some(Object::Dictionary(d)) => name(doc, d, b"BaseEncoding").and_then(|n| table(&n)),
            _ => None,
        };
        // What the font program itself says comes first, then the PDF's own encoding over it.
        add_table(
            &mut names,
            match plain {
                "Symbol" => "symbol",
                "ZapfDingbats" => "zapf",
                _ if subtype == "TrueType" => "win",
                _ => "standard",
            },
        );
        if let Some(built_in) = desc.and_then(|d| built_in_encoding(doc, d)).filter(|b| !b.is_empty()) {
            names = built_in;
        }
        if let Some(t) = base_encoding {
            add_table(&mut names, t);
        }
        if let Some(Object::Dictionary(d)) = encoding {
            let mut c = 0u32;
            for o in entry(doc, d, b"Differences").and_then(|o| o.as_array().ok()).into_iter().flatten() {
                match deref(doc, o) {
                    Some(Object::Integer(i)) => c = *i as u32,
                    Some(Object::Name(n)) => {
                        names.insert(c, String::from_utf8_lossy(n).into_owned());
                        c += 1;
                    }
                    _ => {}
                }
            }
        }
        if subtype == "Type3" {
            self.unit = numbers(doc, f, b"FontMatrix").and_then(|m| m.first().copied()).unwrap_or(0.001).abs();
        }
        self.default_width = desc.and_then(|d| number(doc, d, b"MissingWidth")).unwrap_or(0.);
        if let Some(widths) = numbers(doc, f, b"Widths") {
            let first = number(doc, f, b"FirstChar").unwrap_or(0.) as u32;
            self.widths = widths.into_iter().enumerate().map(|(k, w)| (first + k as u32, w)).collect();
        } else {
            let bold = self.style & style::BOLD != 0;
            let standard = match plain {
                p if p.starts_with("Courier") => None,
                "Symbol" => Some("Symbol"),
                "ZapfDingbats" => Some("ZapfDingbats"),
                p if p.starts_with("Times") && bold => Some("Times-Bold"),
                p if p.starts_with("Times") && self.style & style::ITALIC != 0 => Some("Times-Italic"),
                p if p.starts_with("Times") => Some("Times-Roman"),
                _ if bold => Some("Helvetica-Bold"),
                _ => Some("Helvetica"),
            };
            match standard {
                None => self.default_width = 600.,
                Some(s) => {
                    let w = &TABLES.widths[s];
                    self.default_width = 500.;
                    self.widths = names.iter().filter_map(|(c, n)| Some((*c, *w.get(n.as_str())?))).collect();
                }
            }
        }
        self.named = names.iter().filter_map(|(c, n)| Some((*c, name_text(n)?))).collect();
    }

    /// Splits a shown string into characters: code, bytes used, width (in text units) and text.
    fn chars(&self, s: &[u8]) -> Vec<(u32, usize, f64, Option<String>)> {
        let mut out = Vec::with_capacity(s.len());
        let mut i = 0;
        while i < s.len() {
            let (c, len) = if !self.wide {
                (u32::from(s[i]), 1)
            } else {
                self.codes
                    .space
                    .iter()
                    .filter(|(n, ..)| *n > 0 && i + n <= s.len())
                    .map(|(n, lo, hi)| (code(&s[i..i + n]), *n, *lo, *hi))
                    .find(|(c, _, lo, hi)| (lo..=hi).contains(&c))
                    .map_or_else(|| (code(&s[i..(i + 2).min(s.len())]), 2), |(c, n, ..)| (c, n))
            };
            i += len;
            let cid = self
                .codes
                .cids
                .iter()
                .find(|(lo, hi, _)| (*lo..=*hi).contains(&c))
                .map_or(c, |(lo, _, to)| to + c - lo);
            let width = self.widths.get(if self.wide { &cid } else { &c }).copied().unwrap_or(self.default_width);
            out.push((c, len, width * self.unit, self.text(c)));
        }
        out
    }

    fn text(&self, c: u32) -> Option<String> {
        let says_something = |t: &&String| {
            !t.is_empty()
                && !t.chars().any(|c| c == '\u{FFFD}' || c == '\0' || matches!(c, '\u{E000}'..='\u{F8FF}'))
        };
        self.to_unicode
            .get(&c)
            .filter(says_something)
            .or_else(|| self.named.get(&c).filter(says_something))
            .map(|t| accent_form(t))
            .or_else(|| self.unicode_codes.then(|| char::from_u32(c).map(String::from)).flatten())
    }
}

fn font_style(doc: &Document, base: &str, desc: Option<&Dictionary>) -> u8 {
    let full = desc.and_then(|d| name(doc, d, b"FontName")).unwrap_or_default();
    let n = format!("{base} {full}").to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| n.contains(w));
    let flags = desc.and_then(|d| number(doc, d, b"Flags")).unwrap_or(0.) as u32;
    let mut s = 0;
    let weight = desc.and_then(|d| number(doc, d, b"FontWeight")).unwrap_or(0.);
    if weight >= 600.
        || flags & (1 << 18) != 0
        || has(&["bold", "cmbx", "cmssbx", "-medi", "black", "heavy", "semibold", "demi", "sfbx", "linbiolinumtb", "libertinetb", "-bd"])
    {
        s |= style::BOLD;
    }
    if has(&["italic", "oblique", "cmti", "cmsl", "-ital", "reguital", "slanted", "sfti", "libertineti"]) || flags & (1 << 6) != 0 {
        s |= style::ITALIC;
    }
    if has(&["cmmi", "cmsy", "cmex", "msbm", "msam", "math", "cmbsy", "eufm", "rsfs", "stmary", "wasy", "txsy", "txmi", "pxsy", "pxmi", "mtsy", "mtmi", "symbolmt", "bbm", "dsrom", "eusm", "txex", "esint"]) {
        s |= style::MATH;
    }
    if has(&["mono", "courier", "cmtt", "consol", "typewriter", "menlo", "inconsolata", "sftt", "code"]) || flags & 1 != 0 {
        s |= style::MONO;
    }
    s
}

/// The glyph name of each code, as the embedded font program lists them.
fn built_in_encoding(doc: &Document, desc: &Dictionary) -> Option<HashMap<u32, String>> {
    if let Some(Object::Stream(s)) = entry(doc, desc, b"FontFile") {
        return Some(type1_encoding(&contents(s)));
    }
    let Some(Object::Stream(s)) = entry(doc, desc, b"FontFile3") else { return None };
    if name(doc, &s.dict, b"Subtype").as_deref() != Some("Type1C") {
        return None;
    }
    let data = contents(s);
    std::panic::catch_unwind(|| {
        let t = cff_parser::Table::parse(&data)?;
        Some(
            (0..=255u8)
                .filter_map(|c| {
                    let g = t.glyph_index(c)?;
                    Some((u32::from(c), t.glyph_name(g).filter(|n| *n != ".notdef")?.to_string()))
                })
                .collect(),
        )
    })
    .ok()?
}

/// Reads the `dup 65 /A put` lines of a Type1 font's clear-text part.
fn type1_encoding(font: &[u8]) -> HashMap<u32, String> {
    let head = &font[..font.windows(5).position(|w| w == b"eexec").unwrap_or(font.len().min(20_000))];
    let text = String::from_utf8_lossy(head);
    let mut out = HashMap::new();
    let words: Vec<&str> = text.split_whitespace().collect();
    for w in words.windows(4) {
        if let ("dup", Ok(c), Some(n), "put") = (w[0], w[1].parse::<u32>(), w[2].strip_prefix('/'), w[3]) {
            if n != ".notdef" {
                out.insert(c, n.to_string());
            }
        }
    }
    out
}

// ---- Page contents ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug)]
struct Matrix([f64; 6]);

impl Matrix {
    const ID: Matrix = Matrix([1., 0., 0., 1., 0., 0.]);
    fn from(ops: &[Object]) -> Option<Matrix> {
        let v: Vec<f64> = ops.iter().filter_map(num).collect();
        Some(Matrix(v.get(..6)?.try_into().ok()?))
    }
    /// This matrix applied first, then `b`.
    fn then(self, b: Matrix) -> Matrix {
        let (a, b) = (self.0, b.0);
        Matrix([
            a[0] * b[0] + a[1] * b[2],
            a[0] * b[1] + a[1] * b[3],
            a[2] * b[0] + a[3] * b[2],
            a[2] * b[1] + a[3] * b[3],
            a[4] * b[0] + a[5] * b[2] + b[4],
            a[4] * b[1] + a[5] * b[3] + b[5],
        ])
    }
    fn point(&self, x: f64, y: f64) -> (f64, f64) {
        let m = self.0;
        (x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5])
    }
    fn rect(&self, x0: f64, y0: f64, x1: f64, y1: f64) -> Rect {
        let mut r = Rect::EMPTY;
        for (x, y) in [(x0, y0), (x1, y0), (x0, y1), (x1, y1)] {
            r.add(self.point(x, y));
        }
        r
    }
}

/// `[left, bottom, right, top]` in the page's own coordinates.
#[derive(Clone, Copy, Debug)]
struct Rect([f64; 4]);

impl Rect {
    const EMPTY: Rect = Rect([f64::MAX, f64::MAX, f64::MIN, f64::MIN]);
    fn add(&mut self, (x, y): (f64, f64)) {
        let r = &mut self.0;
        *r = [r[0].min(x), r[1].min(y), r[2].max(x), r[3].max(y)];
    }
    fn and(self, o: Rect) -> Rect {
        let (a, b) = (self.0, o.0);
        Rect([a[0].max(b[0]), a[1].max(b[1]), a[2].min(b[2]), a[3].min(b[3])])
    }
    fn is_empty(&self) -> bool {
        self.0[2] < self.0[0] || self.0[3] < self.0[1]
    }
    fn width(&self) -> f64 {
        self.0[2] - self.0[0]
    }
    fn height(&self) -> f64 {
        self.0[3] - self.0[1]
    }
}

#[derive(Clone)]
struct State {
    ctm: Matrix,
    clip: Rect,
    font: Option<Rc<Font>>,
    size: f64,
    char_space: f64,
    word_space: f64,
    scale: f64,
    leading: f64,
    rise: f64,
    hidden: bool,
    white_fill: bool,
    white_stroke: bool,
}

struct PageReader<'a> {
    doc: &'a Document,
    fonts: &'a mut HashMap<ObjectId, Rc<Font>>,
    page: Page,
    bounds: Rect,
    /// Characters drawn invisibly: the text layer of a scan.
    hidden: Vec<Glyph>,
    /// Filled outlines that may be letters.
    drawn: Vec<Drawn>,
    /// The figure (a drawing placed on the page as one object) being read, counting from 1.
    form: u16,
    forms: u16,
    unknown: usize,
    operations: usize,
}

const MAX_DEPTH: usize = 12;
const MAX_OPERATIONS: usize = 3_000_000;
const MAX_GRAPHICS: usize = 20_000;
const MAX_DRAWN: usize = 4_000;

impl<'a> PageReader<'a> {
    fn new(doc: &'a Document, page_id: ObjectId, fonts: &'a mut HashMap<ObjectId, Rc<Font>>) -> Self {
        let b = inherited(doc, page_id, b"MediaBox")
            .and_then(|o| o.as_array().ok())
            .map(|a| a.iter().filter_map(|o| num(deref(doc, o)?)).collect::<Vec<_>>())
            .filter(|v| v.len() == 4)
            .unwrap_or_else(|| vec![0., 0., 612., 792.]);
        let bounds = Rect([b[0].min(b[2]), b[1].min(b[3]), b[0].max(b[2]), b[1].max(b[3])]);
        PageReader {
            doc,
            fonts,
            page: Page { width: bounds.width(), height: bounds.height(), ..Default::default() },
            bounds,
            hidden: Vec::new(),
            drawn: Vec::new(),
            form: 0,
            forms: 0,
            unknown: 0,
            operations: 0,
        }
    }

    fn run(&mut self, page_id: ObjectId) {
        let doc = self.doc;
        let mut data = Vec::new();
        for id in doc.get_page_contents(page_id) {
            if let Ok(Object::Stream(s)) = doc.get_object(id) {
                data.extend(contents(s));
                data.push(b'\n');
            }
        }
        let empty = Dictionary::new();
        let resources = inherited(doc, page_id, b"Resources").and_then(|o| o.as_dict().ok()).unwrap_or(&empty);
        let state = State {
            ctm: Matrix::ID,
            clip: self.bounds,
            font: None,
            size: 0.,
            char_space: 0.,
            word_space: 0.,
            scale: 1.,
            leading: 0.,
            rise: 0.,
            hidden: false,
            white_fill: false,
            white_stroke: false,
        };
        self.stream(&data, resources, state, 0);
    }

    fn finish(mut self) -> Page {
        // A scan's text layer is all the text there is; next to real text it only doubles it.
        if self.page.glyphs.len() < 50 && self.hidden.len() > self.page.glyphs.len() {
            self.page.glyphs = std::mem::take(&mut self.hidden);
            for (i, g) in self.page.glyphs.iter_mut().enumerate() {
                g.seq = i;
            }
            self.page.graphics.clear();
        } else {
            let areas = pdfsymbol::insert(&mut self.page.glyphs, &self.drawn, self.page.height);
            // A letter isn't a picture.
            self.page.graphics.retain(|g| {
                g.kind != GraphicKind::Fill
                    || !areas.iter().any(|a| {
                        g.x0 > a[0] - 0.1 && g.x1 < a[2] + 0.1 && g.y0 > a[1] - 0.1 && g.y1 < a[3] + 0.4 * (a[3] - a[1])
                    })
            });
        }
        self.page
    }

    fn font(&mut self, resources: &Dictionary, key: &[u8]) -> Option<Rc<Font>> {
        let doc = self.doc;
        let fonts = dict(doc, resources, b"Font")?;
        let id = fonts.get(key).ok()?.as_reference().ok();
        if let Some(f) = id.and_then(|id| self.fonts.get(&id)) {
            return Some(f.clone());
        }
        let font = Rc::new(Font::new(doc, dict(doc, fonts, key)?));
        if let Some(id) = id {
            self.fonts.insert(id, font.clone());
        }
        Some(font)
    }

    fn graphic(&mut self, kind: GraphicKind, r: Rect, clip: Rect) {
        let r = r.and(clip);
        if r.is_empty() || self.page.graphics.len() >= MAX_GRAPHICS {
            return;
        }
        // A page background says nothing.
        if r.width() * r.height() > 0.85 * self.bounds.width() * self.bounds.height() {
            return;
        }
        let top = self.bounds.height();
        self.page.graphics.push(Graphic {
            kind,
            x0: r.0[0],
            y0: top - r.0[3],
            x1: r.0[2],
            y1: top - r.0[1],
            form: self.form,
        });
    }

    fn show(&mut self, st: &State, tm: &mut Matrix, s: &[u8]) {
        let Some(font) = st.font.clone() else { return };
        for (c, len, width, text) in font.chars(s) {
            let trm = Matrix([st.size * st.scale, 0., 0., st.size, 0., st.rise]).then(*tm).then(st.ctm);
            let space = st.char_space + if len == 1 && c == 32 { st.word_space } else { 0. };
            let advance = (width * st.size + space) * st.scale;
            self.glyph(st, &font, trm, width, text);
            *tm = Matrix([1., 0., 0., 1., advance, 0.]).then(*tm);
        }
    }

    fn glyph(&mut self, st: &State, font: &Font, trm: Matrix, width: f64, text: Option<String>) {
        let m = trm.0;
        // Type3 glyphs may be drawn upside down in their own space.
        let (a, d) = (m[0], if font.unit == 0.001 { m[3] } else { m[3].abs() });
        let text: String = match text {
            Some(t) => t.chars().filter(|c| !c.is_control()).collect(),
            None => {
                self.unknown += 1;
                "\u{FFFD}".into()
            }
        };
        let glyphs = if st.hidden { &mut self.hidden } else { &mut self.page.glyphs };
        if text.trim().is_empty() {
            if let Some(g) = glyphs.last_mut() {
                g.space_after = true;
            }
            return;
        }
        let (x, y) = (m[4], m[5]);
        let upright = a > 0. && d > 0. && m[1].abs().max(m[2].abs()) <= 0.35 * a.min(d);
        if !upright || m[1].abs() > 0.01 * a {
            // Turned text (axis titles, margin stamps) is part of the picture around it.
            let r = trm.rect(0., -0.2, width, 0.8);
            if !st.hidden && r.0[0] > self.bounds.0[0] + 0.06 * self.bounds.width() {
                self.graphic(GraphicKind::Label, r, st.clip);
            }
            return;
        }
        let size = (a * d).sqrt();
        let c = st.clip.0;
        let mid = x + 0.5 * width * a;
        if !(1.0..300.0).contains(&size) || mid < c[0] - 1. || mid > c[2] + 1. || y > c[3] + 1. || y + 0.6 * d < c[1] {
            return;
        }
        let seq = glyphs.len();
        glyphs.push(Glyph {
            x,
            y: self.bounds.height() - y,
            end: x + width * a,
            size,
            text,
            accent: None,
            seq,
            space_after: false,
            style: font.style,
            form: self.form,
        });
    }

    fn stream(&mut self, data: &[u8], resources: &Dictionary, mut st: State, depth: usize) {
        let Ok(content) = Content::decode(data) else { return };
        let mut stack: Vec<State> = Vec::new();
        let (mut tm, mut tlm) = (Matrix::ID, Matrix::ID);
        // The pieces of the path being drawn, and whether it will also clip.
        let mut path: Vec<Rect> = Vec::new();
        let mut shape = pdfsymbol::Path::default();
        let mut at = (0., 0.);
        let mut clips = false;
        for op in &content.operations {
            self.operations += 1;
            if self.operations > MAX_OPERATIONS {
                return;
            }
            let o = &op.operands;
            let n = |i: usize| o.get(i).and_then(num).unwrap_or(0.);
            match op.operator.as_str() {
                "q" => stack.push(st.clone()),
                "Q" => {
                    if let Some(s) = stack.pop() {
                        st = s;
                    }
                }
                "cm" => {
                    if let Some(m) = Matrix::from(o) {
                        st.ctm = m.then(st.ctm);
                    }
                }
                "BT" => (tm, tlm) = (Matrix::ID, Matrix::ID),
                "Tf" => {
                    if let Some(key) = o.first().and_then(|k| k.as_name().ok()) {
                        st.font = self.font(resources, key);
                    }
                    st.size = n(1);
                }
                "Tc" => st.char_space = n(0),
                "Tw" => st.word_space = n(0),
                "Tz" => st.scale = n(0) / 100.,
                "TL" => st.leading = n(0),
                "Ts" => st.rise = n(0),
                "Tr" => st.hidden = n(0) == 3.,
                "Tm" => {
                    if let Some(m) = Matrix::from(o) {
                        (tm, tlm) = (m, m);
                    }
                }
                "Td" | "TD" | "T*" => {
                    if op.operator == "TD" {
                        st.leading = -n(1);
                    }
                    let (x, y) = if op.operator == "T*" { (0., -st.leading) } else { (n(0), n(1)) };
                    tlm = Matrix([1., 0., 0., 1., x, y]).then(tlm);
                    tm = tlm;
                }
                "Tj" | "'" | "\"" => {
                    if op.operator != "Tj" {
                        tlm = Matrix([1., 0., 0., 1., 0., -st.leading]).then(tlm);
                        tm = tlm;
                    }
                    if op.operator == "\"" {
                        (st.word_space, st.char_space) = (n(0), n(1));
                    }
                    if let Some(Object::String(s, _)) = o.last() {
                        self.show(&st, &mut tm, s);
                    }
                }
                "TJ" => {
                    for e in o.first().and_then(|a| a.as_array().ok()).into_iter().flatten() {
                        if let Object::String(s, _) = e {
                            self.show(&st, &mut tm, s);
                        } else if let Some(k) = num(e) {
                            tm = Matrix([1., 0., 0., 1., -k / 1000. * st.size * st.scale, 0.]).then(tm);
                        }
                    }
                }
                "m" => {
                    at = st.ctm.point(n(0), n(1));
                    let mut r = Rect::EMPTY;
                    r.add(at);
                    path.push(r);
                    shape.start(at);
                }
                "l" | "c" | "v" | "y" => {
                    if path.is_empty() {
                        path.push(Rect::EMPTY);
                    }
                    let r = path.last_mut().unwrap();
                    r.add(at);
                    let from = at;
                    let mut points = Vec::with_capacity(3);
                    for p in o.chunks(2).filter(|p| p.len() == 2) {
                        at = st.ctm.point(num(&p[0]).unwrap_or(0.), num(&p[1]).unwrap_or(0.));
                        r.add(at);
                        points.push(at);
                    }
                    match points[..] {
                        [a, b, to] => shape.curve(from, a, b, to),
                        [a, to] if op.operator == "v" => shape.curve(from, from, a, to),
                        [a, to] => shape.curve(from, a, to, to),
                        [to] => shape.line(to),
                        _ => {}
                    }
                }
                "re" => path.push(st.ctm.rect(n(0), n(1), n(0) + n(2), n(1) + n(3))),
                "W" | "W*" => clips = true,
                "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" | "n" => {
                    let fills = matches!(op.operator.as_str(), "f" | "F" | "f*" | "B" | "B*" | "b" | "b*");
                    let strokes = matches!(op.operator.as_str(), "S" | "s" | "B" | "B*" | "b" | "b*");
                    if (fills && !st.white_fill) || (strokes && !st.white_stroke) {
                        for r in &path {
                            let kind = if r.height() < 2. && r.width() > 8. {
                                GraphicKind::Rule
                            } else if fills && !strokes {
                                GraphicKind::Fill
                            } else {
                                GraphicKind::Drawing
                            };
                            self.graphic(kind, *r, st.clip);
                        }
                    }
                    if fills && !st.white_fill && self.drawn.len() < MAX_DRAWN {
                        self.drawn.extend(Drawn::new(&shape, self.page.glyphs.len()));
                    }
                    shape = Default::default();
                    if std::mem::take(&mut clips) {
                        let mut all = Rect::EMPTY;
                        for r in &path {
                            all.add((r.0[0], r.0[1]));
                            all.add((r.0[2], r.0[3]));
                        }
                        st.clip = st.clip.and(all);
                    }
                    path.clear();
                }
                "g" | "rg" => st.white_fill = o.iter().filter_map(num).all(|v| v > 0.995),
                "G" | "RG" => st.white_stroke = o.iter().filter_map(num).all(|v| v > 0.995),
                "k" => st.white_fill = o.iter().filter_map(num).all(|v| v < 0.005),
                "K" => st.white_stroke = o.iter().filter_map(num).all(|v| v < 0.005),
                "sc" | "scn" | "SC" | "SCN" => {
                    let v: Vec<f64> = o.iter().filter_map(num).collect();
                    let white = match v.len() {
                        1 | 3 => v.iter().all(|v| *v > 0.995),
                        4 => v.iter().all(|v| *v < 0.005),
                        _ => false,
                    };
                    if op.operator.starts_with('s') {
                        st.white_fill = white;
                    } else {
                        st.white_stroke = white;
                    }
                }
                "cs" => st.white_fill = false,
                "CS" => st.white_stroke = false,
                "sh" => self.graphic(GraphicKind::Drawing, st.clip, st.clip),
                "BI" => self.graphic(GraphicKind::Image, st.ctm.rect(0., 0., 1., 1.), st.clip),
                "Do" => {
                    if let Some(key) = o.first().and_then(|k| k.as_name().ok()) {
                        self.object(resources, key, &st, depth);
                    }
                }
                _ => {}
            }
        }
    }

    /// An image, or a drawing with contents of its own, placed on the page.
    fn object(&mut self, resources: &Dictionary, key: &[u8], st: &State, depth: usize) {
        let doc = self.doc;
        let Some(Object::Stream(x)) = dict(doc, resources, b"XObject").and_then(|d| entry(doc, d, key)) else {
            return;
        };
        if name(doc, &x.dict, b"Subtype").as_deref() != Some("Form") {
            self.graphic(GraphicKind::Image, st.ctm.rect(0., 0., 1., 1.), st.clip);
            return;
        }
        if depth >= MAX_DEPTH {
            return;
        }
        let mut st = st.clone();
        if let Some(m) = numbers(doc, &x.dict, b"Matrix").and_then(|m| m.get(..6)?.try_into().ok()) {
            st.ctm = Matrix(m).then(st.ctm);
        }
        if let Some(b) = numbers(doc, &x.dict, b"BBox").filter(|b| b.len() == 4) {
            st.clip = st.clip.and(st.ctm.rect(b[0], b[1], b[2], b[3]));
        }
        if st.clip.is_empty() {
            return;
        }
        // Some publishers wrap the whole page in one object; that is the page, not a figure.
        let area = st.clip.width() * st.clip.height();
        let figure = self.form == 0 && area < 0.7 * self.bounds.width() * self.bounds.height();
        let (glyphs, graphics) = (self.page.glyphs.len(), self.page.graphics.len());
        if figure {
            self.forms += 1;
            self.form = self.forms;
        }
        let clip = st.clip;
        let own = dict(doc, &x.dict, b"Resources").unwrap_or(resources);
        self.stream(&contents(x), own, st, depth + 1);
        if figure {
            // Text wrapped in an object without any picture is ordinary text.
            let drawn = self.page.graphics[graphics..].iter().any(|g| g.kind != GraphicKind::Rule);
            if drawn {
                self.graphic(GraphicKind::Form, clip, clip);
            } else {
                self.page.glyphs[glyphs..].iter_mut().for_each(|g| g.form = 0);
                self.page.graphics[graphics..].iter_mut().for_each(|g| g.form = 0);
            }
            self.form = 0;
        }
    }
}

/// A page attribute, which may be set on one of the page's parents.
fn inherited<'a>(doc: &'a Document, page: ObjectId, key: &[u8]) -> Option<&'a Object> {
    let mut d = doc.get_dictionary(page).ok()?;
    for _ in 0..32 {
        if let Some(o) = entry(doc, d, key) {
            return Some(o);
        }
        d = dict(doc, d, b"Parent")?;
    }
    None
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A one-page PDF with these page instructions and extra objects from number 6 on.
    pub(crate) fn pdf(content: &str, resources: &str, extra: &[&str]) -> Vec<u8> {
        let stream = format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len());
        let page = format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> {resources} >> /Contents 5 0 R >>"
        );
        let mut objects = vec![
            "<< /Type /Catalog /Pages 2 0 R /Outlines 9 0 R >>",
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            page.as_str(),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding << /Differences [65 /alpha /f_i] >> >>",
            stream.as_str(),
        ];
        objects.extend(extra);
        let mut out = b"%PDF-1.4\n".to_vec();
        let mut at = Vec::new();
        for (i, o) in objects.iter().enumerate() {
            at.push(out.len());
            out.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).bytes());
        }
        let xref = out.len();
        out.extend(format!("xref\n0 {}\n0000000000 65535 f \n", at.len() + 1).bytes());
        for a in &at {
            out.extend(format!("{a:010} 00000 n \n").bytes());
        }
        out.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", at.len() + 1).bytes());
        out
    }

    #[test]
    fn places_characters_and_names_them() {
        let t = read(&pdf("BT /F1 10 Tf 100 700 Td (hi AB) Tj ET", "", &[])).unwrap();
        let g = &t.pages[0].glyphs;
        assert_eq!(g.iter().map(|g| g.text.as_str()).collect::<Vec<_>>(), ["h", "i", "α", "ﬁ"], "a ligature is one glyph");
        assert_eq!((g[0].x, g[0].y, g[0].size), (100., 100., 10.));
        assert!((g[1].x - 105.56).abs() < 0.01, "the width of h in Times-Bold: {}", g[1].x);
        assert!(g[1].space_after && g[0].style & style::BOLD != 0);
    }

    #[test]
    fn text_inside_a_placed_drawing_lands_where_it_is_drawn() {
        let drawing = "0 0 20 20 re f BT /F1 5 Tf 10 10 Td (x) Tj 100 0 Td (y) Tj ET";
        let form = &format!(
            "<< /Type /XObject /Subtype /Form /BBox [0 0 50 50] /Matrix [2 0 0 2 0 0] /Length {} >>\nstream\n{drawing}\nendstream",
            drawing.len()
        );
        let t = read(&pdf("q 1 0 0 1 200 300 cm /X Do Q BT /F1 10 Tf 20 20 Td (z) Tj ET", "/XObject << /X 6 0 R >>", &[form])).unwrap();
        let p = &t.pages[0];
        let found: Vec<_> = p.glyphs.iter().map(|g| (g.text.as_str(), g.x, g.y, g.size, g.form)).collect();
        assert_eq!(found, [("x", 220., 480., 10., 1), ("z", 20., 780., 10., 0)], "y is outside the drawing's box");
        let form = p.graphics.iter().find(|g| g.kind == GraphicKind::Form).unwrap();
        assert_eq!((form.x0, form.y0, form.x1, form.y1), (200., 400., 300., 500.));
    }

    #[test]
    fn reads_character_maps() {
        let m = cmap(b"1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfrange <01> <03> <0041> <05> <06> [<00660069> <0394>] endbfrange 1 beginbfchar <09> <D835DC00> endbfchar 1 beginbfrange <10> <11> <006600660069> endbfrange");
        let get = |c: u32| m.text[&c].as_str();
        assert_eq!((get(1), get(3), get(5), get(6), get(9)), ("A", "C", "fi", "Δ", "𝐀"));
        assert_eq!(get(0x11), "ffj", "long targets don't break the font");
        assert_eq!(m.space, [(1, 0, 255)]);
    }

    #[test]
    fn a_damaged_file_is_an_error() {
        assert!(read(b"%PDF-1.4 nothing here").is_err());
    }
}
