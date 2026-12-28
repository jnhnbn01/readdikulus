//! arXiv HTML (LaTeXML) import with a PDF fallback for papers without an HTML rendering.

use crate::model::{Block, Builder, Doc, normalize};
use base64::Engine;
use regex::Regex;
use scraper::{ElementRef, Html, Node, Selector};
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;
use std::time::Duration;
use url::Url;

const MAX_HTML: usize = 30 * 1024 * 1024;
const MAX_PDF: usize = 80 * 1024 * 1024;
const MAX_IMAGE: usize = 10 * 1024 * 1024;

static NEW_ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|[/:\s])(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?/?$").unwrap()
});
static OLD_ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|[/:\s])([a-z\-]+(?:\.[a-z]{2})?/\d{7}(?:v\d+)?)(?:\.pdf)?/?$").unwrap()
});
static INLINE_ARXIV_ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)arxiv\s*[:.]\s*(\d{4}\.\d{4,5}(?:v\d+)?|[a-z\-]+(?:\.[a-z]{2})?/\d{7}(?:v\d+)?)")
        .unwrap()
});

/// Finds an embedded arXiv identifier anywhere in free text (e.g., `arXiv:2401.12345v2` on
/// page 1 of a PDF, or an arXiv DOI `10.48550/arXiv.2401.12345`).
pub fn find_id_in_text(text: &str) -> Option<String> {
    INLINE_ARXIV_ID
        .captures(text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

/// The arXiv version of the PDF whose first page has this text. A page can also mention some other
/// paper's id, so the title has to be on it.
pub fn fetch_for_first_page(page: &str) -> Option<Doc> {
    fetch_html_only(&find_id_in_text(page)?).filter(|d| title_is_on_page(&d.title, page))
}

/// Whether the words of a title are on a page, however the page breaks or spaces them.
pub fn title_is_on_page(title: &str, page: &str) -> bool {
    let squash = |s: &str| s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect::<String>();
    let page = squash(&crate::model::normalize(page));
    // Math in a title is only a `⟦M0⟧` mark here.
    let title: String = title.split('⟦').enumerate().map(|(i, s)| if i == 0 { s } else { s.split_once('⟧').map_or(s, |p| p.1) }).collect();
    let words: Vec<String> = title.split(|c: char| !c.is_alphanumeric()).map(squash).filter(|w| w.chars().count() >= 3).collect();
    let found = words.iter().filter(|w| page.contains(w.as_str())).count();
    words.is_empty() || found * 5 >= words.len() * 4
}

/// Fetches the official BibTeX entry for an arXiv paper from `https://arxiv.org/bibtex/<id>`.
pub fn fetch_bibtex(id: &str) -> Option<String> {
    let bare = id.trim().trim_end_matches(|c: char| c.is_whitespace());
    if bare.is_empty() {
        return None;
    }
    let url = format!("https://arxiv.org/bibtex/{bare}");
    let resp = client()
        .get(&url)
        .timeout(Duration::from_secs(10))
        .send()
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let text = resp.text().ok()?;
    let trimmed = text.trim();
    (trimmed.starts_with('@') && trimmed.contains('{')).then(|| trimmed.to_string())
}

/// Extracts a canonical arXiv identifier from an ID, `arXiv:` reference, or arxiv.org URL.
pub fn parse_id(input: &str) -> Option<String> {
    let mut s = input.trim().to_string();
    if s.starts_with("http://") || s.starts_with("https://") || s.starts_with("arxiv.org/") {
        if !s.contains("://") {
            s = format!("https://{s}");
        }
        let u = Url::parse(&s).ok()?;
        let host = u.host_str()?.trim_start_matches("www.");
        if !matches!(host, "arxiv.org" | "export.arxiv.org") {
            return None;
        }
        let path = u.path();
        let rest = ["/abs/", "/pdf/", "/html/"]
            .iter()
            .find_map(|p| path.strip_prefix(p))?;
        s = format!("/{rest}");
    } else {
        s = format!(" {s}");
    }
    NEW_ID
        .captures(&s)
        .or_else(|| OLD_ID.captures(&s))
        .map(|c| c[1].to_string())
}

pub fn client() -> reqwest::blocking::Client {
    reqwest::blocking::Client::builder()
        .user_agent(concat!(
            "openpaper/",
            env!("CARGO_PKG_VERSION"),
            " (paper reader)"
        ))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(60))
        .build()
        .expect("http client")
}

fn read_capped(resp: reqwest::blocking::Response, cap: usize) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut buf = Vec::new();
    resp.take(cap as u64 + 1)
        .read_to_end(&mut buf)
        .map_err(|_| "Couldn't read the response".to_string())?;
    if buf.len() > cap {
        return Err("The file is too large".into());
    }
    Ok(buf)
}

/// GET with a few retries for the failures arXiv produces under load: connection resets,
/// `429 Too Many Requests` and `5xx` (honouring a short `Retry-After`).
fn get_retry(http: &reqwest::blocking::Client, url: &str, attempts: u32) -> Result<reqwest::blocking::Response, String> {
    let mut last_err = "Couldn't connect to arXiv".to_string();
    for attempt in 0..attempts.max(1) {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(700 * u64::from(attempt)));
        }
        match http.get(url).send() {
            Ok(resp) => {
                let code = resp.status().as_u16();
                if (code == 429 || (500..600).contains(&code)) && attempt + 1 < attempts {
                    let wait = resp
                        .headers()
                        .get(reqwest::header::RETRY_AFTER)
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.trim().parse::<u64>().ok())
                        .unwrap_or(0)
                        .min(8);
                    if wait > 0 {
                        std::thread::sleep(Duration::from_secs(wait));
                    }
                    last_err = if code == 429 { "arXiv is rate-limiting requests. Try again in a minute".into() } else { "arXiv is having trouble right now. Try again in a minute".into() };
                    continue;
                }
                return Ok(resp);
            }
            Err(e) => {
                last_err = if e.is_timeout() { "arXiv took too long to respond".into() } else { "Couldn't connect to arXiv".into() };
            }
        }
    }
    Err(last_err)
}

/// Characters of translatable prose in a parsed paper.
fn prose_chars(doc: &Doc) -> usize {
    doc.blocks
        .iter()
        .map(|b| match b {
            Block::Heading { unit, .. } | Block::Para { unit } => unit.sentences.iter().map(|s| s.chars().count()).sum(),
            _ => 0,
        })
        .sum()
}

/// A LaTeXML rendering that converted only a sliver of the paper (failed conversions often keep
/// the title and abstract and lose the body) is worth comparing against the PDF.
const THIN_HTML_CHARS: usize = 4000;

/// Reads arXiv's LaTeXML HTML rendering. `None` when there is none, it's unreadable, or parsing
/// panics on unusual markup, so the caller can fall back to the PDF.
fn try_html(http: &reqwest::blocking::Client, id: &str, attempts: u32) -> Option<Doc> {
    let doc_id = format!("arxiv-{}", id.replace('/', "_"));
    let resp = get_retry(http, &format!("https://arxiv.org/html/{id}"), attempts).ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let is_html = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_none_or(|v| v.contains("html"));
    if !is_html {
        return None;
    }
    // Image paths look like "1706.03762v7/x1.png" relative to /html/.
    let base = Url::parse("https://arxiv.org/html/paper").unwrap();
    // An oversized page is skipped (PDF fallback) rather than failing the whole import.
    let bytes = read_capped(resp, MAX_HTML).ok()?;
    let html = String::from_utf8_lossy(&bytes).into_owned();
    let mut builder = std::panic::catch_unwind(move || parse_html(&html, &base)).ok().flatten()?;
    if builder.title.trim().is_empty() {
        // Some renderings have no title element; the abstract page has it.
        builder.title = title_of(http, id).unwrap_or_default();
    }
    if builder.title.trim().is_empty() {
        builder.title = format!("arXiv:{id}");
    }
    Some(builder.finish(doc_id, &format!("arXiv:{id}")))
}

/// The title on the paper's abstract page. The search API has it too, but is often too busy to answer.
fn title_of(http: &reqwest::blocking::Client, id: &str) -> Option<String> {
    let resp = http.get(format!("https://arxiv.org/abs/{id}")).timeout(Duration::from_secs(10)).send().ok()?;
    if !resp.status().is_success() {
        return None;
    }
    title_on_page(&String::from_utf8_lossy(&read_capped(resp, MAX_HTML).ok()?))
}

fn title_on_page(html: &str) -> Option<String> {
    let sel = Selector::parse("meta[name='citation_title']").unwrap();
    let page = Html::parse_document(html);
    let title = page.select(&sel).next()?.value().attr("content")?;
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    (!title.is_empty()).then_some(title)
}

/// Opens an arXiv paper for reading at once: its PDF and title and nothing more, so the pages show
/// while `zotero::read_text` gets the text, figures and references. A paper that is here already is
/// opened as it is. `None` when there is no PDF to show; then the paper is fetched as a whole.
pub fn open_pdf_first(library: &crate::library::Library, id: &str, title: Option<&str>) -> Option<crate::library::Meta> {
    let doc_id = format!("arxiv-{}", id.replace('/', "_"));
    if let Some(meta) = library.meta(&doc_id) {
        return Some(meta);
    }
    let http = client();
    let known = title.map(str::trim).filter(|t| !t.is_empty()).map(str::to_string);
    let (bytes, title) = std::thread::scope(|scope| {
        let title = scope.spawn(|| known.or_else(|| title_of(&http, id)));
        (download_pdf(&http, id), title.join().ok().flatten())
    });
    std::fs::write(library.pdf_cache_path(&doc_id).ok()?, bytes.ok()?).ok()?;
    library
        .save(&Doc {
            id: doc_id,
            title: title.unwrap_or_else(|| format!("arXiv:{id}")),
            source: crate::zotero::UNREAD.to_string(),
            blocks: Vec::new(),
            math: Vec::new(),
            anchors: HashMap::new(),
            reader: 0,
            pictures: false,
        })
        .ok()
}

/// Adds images and repairs missing figures/references; never fails the import.
/// `pdf` is the paper's PDF when it is here already.
fn finish_html(http: &reqwest::blocking::Client, id: &str, doc: &mut Doc, pdf: Option<&[u8]>) {
    let backup = doc.clone();
    let ok = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        embed_images(http, doc);
        repair_missing_figures_from_arxiv_pdf(http, id, doc, pdf);
    }))
    .is_ok();
    if !ok {
        *doc = backup;
    }
    doc.pictures = doc.blocks.iter().all(|b| match b {
        Block::Figure { images, .. } => images.iter().all(|s| s.starts_with("data:")),
        _ => true,
    });
}

fn download_pdf(http: &reqwest::blocking::Client, id: &str) -> Result<Vec<u8>, String> {
    let resp = get_retry(http, &format!("https://arxiv.org/pdf/{id}"), 3)?;
    let code = resp.status().as_u16();
    if code == 404 || code == 410 {
        return Err(format!("Couldn't find paper {id} on arXiv (it may have been withdrawn)"));
    }
    if !resp.status().is_success() {
        return Err(format!("Couldn't download paper {id} from arXiv"));
    }
    let bytes = read_capped(resp, MAX_PDF)?;
    if !bytes.starts_with(b"%PDF") && !bytes[..bytes.len().min(1024)].windows(5).any(|w| w == b"%PDF-") {
        // arXiv serves a holding page while a fresh submission's PDF is still being built.
        return Err(format!("arXiv hasn't made the PDF for {id} available yet. Try again in a minute"));
    }
    Ok(bytes)
}

fn try_pdf(http: &reqwest::blocking::Client, id: &str, pdf: Option<&[u8]>) -> Result<Doc, String> {
    let doc_id = format!("arxiv-{}", id.replace('/', "_"));
    let mut builder = match pdf {
        Some(bytes) => crate::pdf::parse(bytes)?,
        None => crate::pdf::parse(&download_pdf(http, id)?)?,
    };
    if builder.title.trim().is_empty() {
        builder.title = format!("arXiv:{id}");
    }
    Ok(builder.finish(doc_id, &format!("arXiv:{id} (PDF)")))
}

/// Fetches only arXiv's LaTeXML HTML rendering (never downloads the PDF).
/// Returns `None` when arXiv has no HTML version for this paper or the request fails.
pub fn fetch_html_only(id: &str) -> Option<Doc> {
    let http = reqwest::blocking::Client::builder()
        .user_agent(concat!(
            "openpaper/",
            env!("CARGO_PKG_VERSION"),
            " (paper reader)"
        ))
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(15))
        .build()
        .ok()?;
    let mut doc = try_html(&http, id, 2)?;
    finish_html(&http, id, &mut doc, None);
    Some(doc)
}

/// Opens an arXiv paper: the LaTeXML HTML rendering when it's usable, otherwise the PDF. A thin
/// rendering (a failed conversion that kept little more than the abstract) is compared with the
/// PDF and the fuller one is kept; if the PDF can't be read either, the HTML is still used.
pub fn fetch(id: &str) -> Result<Doc, String> {
    fetch_with(id, None)
}

/// Same as [`fetch`], with the paper's PDF when it was downloaded before.
pub fn fetch_with(id: &str, pdf: Option<&[u8]>) -> Result<Doc, String> {
    let http = client();
    let html = try_html(&http, id, 3);
    if let Some(mut doc) = html.clone().filter(|d| prose_chars(d) >= THIN_HTML_CHARS) {
        finish_html(&http, id, &mut doc, pdf);
        return Ok(doc);
    }
    match try_pdf(&http, id, pdf) {
        Ok(pdf_doc) => match html {
            Some(mut h) if prose_chars(&h) * 2 >= prose_chars(&pdf_doc) => {
                finish_html(&http, id, &mut h, pdf);
                Ok(h)
            }
            _ => Ok(pdf_doc),
        },
        Err(err) => match html {
            Some(mut h) => {
                finish_html(&http, id, &mut h, pdf);
                Ok(h)
            }
            None => Err(err),
        },
    }
}

fn has(e: &ElementRef, class: &str) -> bool {
    e.value().classes().any(|c| c == class)
}

fn math_tex(e: &ElementRef) -> String {
    if let Some(alt) = e.value().attr("alttext") {
        return alt.to_string();
    }
    let sel = Selector::parse(r#"annotation[encoding="application/x-tex"]"#).unwrap();
    e.select(&sel)
        .next()
        .map(|a| a.text().collect())
        .unwrap_or_default()
}

const SKIP_CLASSES: &[&str] = &[
    "ltx_authors",
    "ltx_dates",
    "ltx_page_footer",
    "ltx_note",
    "ltx_TOC",
    "ltx_role_affiliation",
    "ltx_classification",
    // LaTeXML prints macros it couldn't expand (`\xspace`, `\cmark`, custom commands) inside
    // `ltx_ERROR` spans; they are noise in the text, not content.
    "ltx_ERROR",
    "ltx_rdf",
];

fn skipped(e: &ElementRef) -> bool {
    matches!(
        e.value().name(),
        "script" | "style" | "nav" | "header" | "footer" | "button" | "noscript"
    ) || SKIP_CLASSES.iter().any(|c| has(e, c))
}

/// True when a citation anchor's visible text looks like a raw BibTeX citekey (e.g.
/// `wang2024dust3r`, `DeepMVS`, `replica19arxiv`, `smith_2023`, `?`) rather than prose text
/// or a plain number.
fn looks_like_bibtex_key(text: &str) -> bool {
    let t = text.trim().trim_matches(['[', ']', '(', ')']);
    if t.is_empty() || t == "?" {
        return true;
    }
    if t.chars().any(char::is_whitespace) || t.chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    let has_alpha = t.chars().any(|c| c.is_ascii_alphabetic());
    let all_key_chars = t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ':' | '.'));
    // When an anchor already resolves into `bib_nums`, any single-token key (including
    // year-less keys like `DeepMVS` or 2-digit year keys like `replica19arxiv`) is a citekey.
    all_key_chars && has_alpha
}

/// Inline style flags tracked while flattening HTML so nested tags do not double-wrap markers.
#[derive(Clone, Copy, Default)]
struct InlineStyle {
    bold: bool,
    italic: bool,
    code: bool,
}

fn is_bold_elem(e: &ElementRef) -> bool {
    matches!(e.value().name(), "b" | "strong")
        || has(e, "ltx_font_bold")
        || has(e, "ltx_title_runin")
        || has(e, "ltx_title_paragraph")
}

fn is_italic_elem(e: &ElementRef) -> bool {
    matches!(e.value().name(), "em" | "i")
        || has(e, "ltx_font_italic")
        || has(e, "ltx_font_slanted")
        || has(e, "ltx_font_emph")
}

fn is_code_elem(e: &ElementRef) -> bool {
    matches!(e.value().name(), "code" | "tt") || has(e, "ltx_font_typewriter")
}

fn push_wrapped(out: &mut String, inner: &str, open: &str, close: &str) {
    let trimmed = inner.trim();
    if trimmed.is_empty() {
        out.push_str(inner);
        return;
    }
    let lead_len = inner.len() - inner.trim_start().len();
    let trail_start = inner.trim_end().len();
    out.push_str(&inner[..lead_len]);
    out.push_str(open);
    out.push_str(&inner[lead_len..trail_start]);
    out.push_str(close);
    out.push_str(&inner[trail_start..]);
}

/// Pre-collected HTML anchor and bibliography maps for a single arXiv LaTeXML document.
struct HtmlLinks {
    bib_nums: HashMap<String, usize>,
    known_ids: HashSet<String>,
}

/// Registers an element's own `id` (and optionally all descendant `id`s) to `block_idx`.
fn register_elem_anchors(b: &mut Builder, e: ElementRef, block_idx: usize, include_descendants: bool) {
    if let Some(id) = e.value().attr("id") {
        b.register_anchor(id, block_idx);
    }
    if include_descendants {
        let id_sel = Selector::parse("[id]").unwrap();
        for desc in e.select(&id_sel) {
            if let Some(id) = desc.value().attr("id") {
                b.register_anchor(id, block_idx);
            }
        }
    }
}

/// Flattens inline content, replacing math with `⟦M<n>⟧` placeholders, preserving basic HTML
/// emphasis (`**bold**`, `*italic*`, `` `code` ``), external hyperlinks, internal cross-reference
/// anchors (`[Fig. 2](#S3.F2)`), normalizing raw BibTeX citation tags to numbered references, and
/// dropping footnotes.
fn inline(
    b: &mut Builder,
    e: ElementRef,
    links: &HtmlLinks,
    style: InlineStyle,
    out: &mut String,
) {
    for child in e.children() {
        match child.value() {
            Node::Text(t) => out.push_str(t),
            Node::Element(_) => {
                let c = ElementRef::wrap(child).unwrap();
                if has(&c, "ltx_note") {
                    continue;
                }
                match c.value().name() {
                    "math" => {
                        let token = b.math(&math_tex(&c));
                        out.push(' ');
                        out.push_str(&token);
                        out.push(' ');
                    }
                    "br" => out.push(' '),
                    "a" => {
                        let href = c.value().attr("href").map(str::trim).unwrap_or("");
                        let frag = href.rsplit_once('#').map(|(_, f)| f.trim()).unwrap_or("");
                        // 1. Bibliography citation anchor (`#bib.bib22` or `https://arxiv.org/html/...#bib.bib22`)
                        if !frag.is_empty() {
                            if let Some(&num) = links.bib_nums.get(frag) {
                                let raw: String = c.text().collect();
                                if looks_like_bibtex_key(&raw) {
                                    out.push_str(&num.to_string());
                                    continue;
                                }
                                inline(b, c, links, style, out);
                                continue;
                            }
                            // 2. Same-document internal cross-reference anchor (`#S3.F2`, `#S4.T1`, `#S2`, `#S3.E1`)
                            if links.known_ids.contains(frag) {
                                let mut buf = String::new();
                                inline(b, c, links, style, &mut buf);
                                let lead = buf.len() - buf.trim_start().len();
                                let trail = buf.trim_end().len();
                                if lead < trail {
                                    let label = &buf[lead..trail];
                                    if !label.contains("](")
                                        && !label.contains(']')
                                        && !label.contains('\n')
                                    {
                                        out.push_str(&buf[..lead]);
                                        out.push('[');
                                        out.push_str(label);
                                        out.push_str("](#");
                                        out.push_str(frag);
                                        out.push(')');
                                        out.push_str(&buf[trail..]);
                                        continue;
                                    }
                                }
                                out.push_str(&buf);
                                continue;
                            }
                        }
                        // 3. External http(s) hyperlink
                        if href.starts_with("https://") || href.starts_with("http://") {
                            let mut buf = String::new();
                            inline(b, c, links, style, &mut buf);
                            let label = buf.trim();
                            if label.is_empty() {
                                out.push_str(href);
                            } else if label == href
                                || label.starts_with("https://")
                                || label.starts_with("http://")
                            {
                                out.push_str(label);
                            } else {
                                out.push('[');
                                out.push_str(label);
                                out.push_str("](");
                                out.push_str(href);
                                out.push(')');
                            }
                        } else {
                            inline(b, c, links, style, out);
                        }
                    }
                    "cite" if has(&c, "ltx_cite") => {
                        let ref_sel = Selector::parse("a.ltx_ref[href*='#']").unwrap();
                        let mut nums: Vec<usize> = Vec::new();
                        let mut all_bib = true;
                        let mut any_bib_key = false;
                        for a in c.select(&ref_sel) {
                            let href = a
                                .value()
                                .attr("href")
                                .and_then(|h| h.rsplit_once('#').map(|(_, f)| f))
                                .unwrap_or("");
                            if let Some(&n) = links.bib_nums.get(href) {
                                if !nums.contains(&n) {
                                    nums.push(n);
                                }
                                let txt: String = a.text().collect();
                                if looks_like_bibtex_key(&txt) {
                                    any_bib_key = true;
                                }
                            } else {
                                all_bib = false;
                            }
                        }
                        let full_txt = normalize(&c.text().collect::<String>());
                        let bracketed = (full_txt.starts_with('[') && full_txt.ends_with(']'))
                            || (full_txt.starts_with('(') && full_txt.ends_with(')'));
                        if all_bib && !nums.is_empty() && (any_bib_key || bracketed) {
                            let list: Vec<String> = nums.iter().map(usize::to_string).collect();
                            out.push('[');
                            out.push_str(&list.join(", "));
                            out.push(']');
                        } else {
                            inline(b, c, links, style, out);
                        }
                    }
                    _ => {
                        let add_code = !style.code && is_code_elem(&c);
                        let add_bold = !style.bold && !style.code && !add_code && is_bold_elem(&c);
                        let add_italic =
                            !style.italic && !style.code && !add_code && is_italic_elem(&c);
                        if add_code || add_bold || add_italic {
                            let next_style = InlineStyle {
                                bold: style.bold || add_bold,
                                italic: style.italic || add_italic,
                                code: style.code || add_code,
                            };
                            let mut buf = String::new();
                            inline(b, c, links, next_style, &mut buf);
                            if add_code {
                                push_wrapped(out, &buf, "`", "`");
                            } else if add_bold && add_italic {
                                push_wrapped(out, &buf, "***", "***");
                            } else if add_bold {
                                push_wrapped(out, &buf, "**", "**");
                            } else {
                                push_wrapped(out, &buf, "*", "*");
                            }
                        } else {
                            inline(b, c, links, style, out);
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

fn inline_text_with(
    b: &mut Builder,
    e: ElementRef,
    links: &HtmlLinks,
    style: InlineStyle,
) -> String {
    let mut s = String::new();
    inline(b, e, links, style, &mut s);
    // Placeholders were padded with spaces; tighten them before punctuation.
    static TIGHT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(⟧)\s+([.,;:)\]])").unwrap());
    let s = normalize(&s);
    TIGHT.replace_all(&s, "$1$2").into_owned()
}

fn inline_text(b: &mut Builder, e: ElementRef, links: &HtmlLinks) -> String {
    inline_text_with(b, e, links, InlineStyle::default())
}

fn walk(b: &mut Builder, e: ElementRef, base: &Url, links: &HtmlLinks) {
    for child in e.children() {
        if let Some(c) = ElementRef::wrap(child) {
            block(b, c, base, links);
        }
    }
}

fn block(b: &mut Builder, e: ElementRef, base: &Url, links: &HtmlLinks) {
    if skipped(&e) {
        return;
    }
    let name = e.value().name();
    let start_idx = b.blocks.len();
    if let Some(level) = name
        .strip_prefix('h')
        .and_then(|n| n.parse::<u8>().ok())
        .filter(|_| has(&e, "ltx_title"))
    {
        // Headings are already rendered bold, so suppress redundant `**...**` wrappers on titles.
        let text = inline_text_with(
            b,
            e,
            links,
            InlineStyle {
                bold: true,
                italic: false,
                code: false,
            },
        );
        if has(&e, "ltx_title_document") {
            b.title = text.clone();
        }
        let level = if has(&e, "ltx_title_document") {
            1
        } else if has(&e, "ltx_title_abstract") || has(&e, "ltx_title_section") || has(&e, "ltx_title_appendix") {
            2
        } else if has(&e, "ltx_title_subsection") {
            3
        } else if has(&e, "ltx_title_subsubsection") || has(&e, "ltx_title_paragraph") {
            4
        } else {
            level.clamp(1, 4)
        };
        b.heading(level, &text);
        if b.blocks.len() > start_idx {
            register_elem_anchors(b, e, start_idx, true);
        }
        return;
    }
    if name == "table" && (has(&e, "ltx_equation") || has(&e, "ltx_equationgroup")) {
        equation(b, e);
        if b.blocks.len() > start_idx {
            register_elem_anchors(b, e, start_idx, true);
        }
        return;
    }
    if name == "math" && e.value().attr("display") == Some("block") {
        b.blocks.push(Block::Equation {
            tex: vec![normalize(&math_tex(&e))],
            image: None,
            read: false,
        });
        register_elem_anchors(b, e, start_idx, false);
        return;
    }
    if has(&e, "ltx_bibliography") || (name == "section" && e.value().attr("id") == Some("bib")) {
        bibliography(b, e, links);
        if b.blocks.len() > start_idx {
            register_elem_anchors(b, e, start_idx, false);
        }
        return;
    }
    if has(&e, "ltx_listing") || name == "pre" {
        let text: String = e.text().collect();
        b.fixed(&text, true);
        if b.blocks.len() > start_idx {
            register_elem_anchors(b, e, start_idx, false);
        }
        return;
    }
    match name {
        "p" => {
            let text = inline_text(b, e, links);
            b.para(&text);
            if b.blocks.len() > start_idx {
                register_elem_anchors(b, e, start_idx, false);
            }
        }
        "figure" => {
            let sec_sel = Selector::parse("section").unwrap();
            let has_nested_sections = e.select(&sec_sel).next().is_some();
            figure(b, e, base, links);
            if b.blocks.len() > start_idx {
                register_elem_anchors(b, e, start_idx, !has_nested_sections);
            }
        }
        "table" if has(&e, "ltx_tabular") => {
            let rows = table_rows(b, e, base, links);
            if !rows.is_empty() {
                b.blocks.push(Block::Table {
                    caption: None,
                    rows,
                });
                register_elem_anchors(b, e, start_idx, true);
            }
        }
        "li" => {
            let tag = e
                .children()
                .filter_map(ElementRef::wrap)
                .find(|c| has(c, "ltx_tag"));
            b.prefix = tag.map(|t| normalize(&t.text().collect::<String>()));
            for child in e.children() {
                if let Some(c) = ElementRef::wrap(child)
                    && !has(&c, "ltx_tag")
                {
                    block(b, c, base, links);
                }
            }
            b.prefix = None;
            if b.blocks.len() > start_idx {
                register_elem_anchors(b, e, start_idx, false);
            }
        }
        _ => {
            walk(b, e, base, links);
            if b.blocks.len() > start_idx {
                register_elem_anchors(b, e, start_idx, false);
            }
        }
    }
}

fn equation(b: &mut Builder, e: ElementRef) {
    let row_sel = Selector::parse("tr.ltx_eqn_row").unwrap();
    let math_sel = Selector::parse("math").unwrap();
    // A side of the equation that is only a word (`\textrm{Read}`) comes as plain text, not as math.
    let part_sel = Selector::parse("math, .ltx_markedasmath").unwrap();
    let tag_sel = Selector::parse(".ltx_tag_equation").unwrap();
    let mut tex = Vec::new();
    for row in e.select(&row_sel) {
        let parts: Vec<String> = row
            .select(&part_sel)
            .filter_map(|m| {
                if m.value().name() == "math" {
                    return Some(math_tex(&m));
                }
                let words = m.text().collect::<String>();
                let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
                let plain = !words.is_empty() && !words.contains(['\\', '{', '}', '$', '%', '#', '&', '_', '^', '~']);
                (plain && m.select(&math_sel).next().is_none()).then(|| format!("\\text{{{words}}}"))
            })
            .collect();
        if parts.is_empty() {
            continue;
        }
        let mut line = normalize(&parts.join(" "));
        if let Some(tag) = row.select(&tag_sel).next() {
            let tag: String = tag.text().collect();
            let tag = tag
                .trim()
                .trim_start_matches('(')
                .trim_end_matches(')')
                .trim();
            if !tag.is_empty() {
                line.push_str(&format!(" \\tag{{{tag}}}"));
            }
        }
        tex.push(line);
    }
    if tex.is_empty() {
        tex = e
            .select(&math_sel)
            .map(|m| normalize(&math_tex(&m)))
            .collect();
    }
    if !tex.is_empty() {
        b.blocks.push(Block::Equation { tex, image: None, read: false });
    }
}

fn resolve_img_src(el: ElementRef, base: &Url) -> Option<String> {
    let src = el
        .value()
        .attr("src")
        .or_else(|| el.value().attr("data"))?
        .trim();
    if src.is_empty() {
        return None;
    }
    if src.starts_with("data:") {
        Some(src.to_string())
    } else {
        base.join(src).ok().map(|u| u.to_string())
    }
}

/// True when an HTML `<img>` / `<object>` is a small decorative icon (e.g., GitHub/HuggingFace
/// badge next to a URL in an arXiv paper header table) rather than a full figure.
fn is_small_icon_img(el: ElementRef) -> bool {
    let small_dim = |attr: &str| {
        el.value()
            .attr(attr)
            .and_then(|v| v.trim().trim_end_matches("px").parse::<f32>().ok())
            .is_some_and(|n| n > 0.0 && n <= 48.0)
    };
    if small_dim("width") || small_dim("height") {
        return true;
    }
    if let Some(style) = el.value().attr("style") {
        let lower = style.to_ascii_lowercase();
        for prop in ["width:", "height:", "max-width:", "max-height:"] {
            if let Some(after) = lower.split(prop).nth(1) {
                let val = after.split(';').next().unwrap_or("").trim();
                if let Some(n) = val.strip_suffix("px").and_then(|x| x.trim().parse::<f32>().ok()) {
                    if n > 0.0 && n <= 48.0 {
                        return true;
                    }
                } else if let Some(n) = val.strip_suffix("pt").and_then(|x| x.trim().parse::<f32>().ok()) {
                    if n > 0.0 && n <= 36.0 {
                        return true;
                    }
                } else if let Some(n) = val
                    .strip_suffix("em")
                    .or_else(|| val.strip_suffix("ex"))
                    .and_then(|x| x.trim().parse::<f32>().ok())
                {
                    if n > 0.0 && n <= 3.2 {
                        return true;
                    }
                }
            }
        }
    }
    let src_alt = format!(
        "{} {}",
        el.value().attr("src").unwrap_or(""),
        el.value().attr("alt").unwrap_or("")
    )
    .to_ascii_lowercase();
    [
        "icon",
        "logo",
        "badge",
        "github",
        "huggingface",
        "modelscope",
        "emoji",
        "favicon",
    ]
    .iter()
    .any(|kw| src_alt.contains(kw))
}

fn table_rows(
    b: &mut Builder,
    e: ElementRef,
    base: &Url,
    links: &HtmlLinks,
) -> Vec<Vec<String>> {
    let tr = Selector::parse("tr").unwrap();
    let cell = Selector::parse("td, th").unwrap();
    let img_sel = Selector::parse("img[src], object[data]").unwrap();
    e.select(&tr)
        .map(|row| {
            row.select(&cell)
                .map(|c| {
                    let text = inline_text(b, c, links);
                    let imgs: Vec<String> = c
                        .select(&img_sel)
                        .filter_map(|i| {
                            let url = resolve_img_src(i, base)?;
                            let tag = if is_small_icon_img(i) { "ICON" } else { "IMG" };
                            Some(format!("⟦{tag}:{url}⟧"))
                        })
                        .collect();
                    match (imgs.is_empty(), text.is_empty()) {
                        (true, _) => text,
                        (false, true) => imgs.join(" "),
                        (false, false) => format!("{} {text}", imgs.join(" ")),
                    }
                })
                .collect::<Vec<_>>()
        })
        .filter(|cells| cells.iter().any(|c| !c.is_empty()))
        .collect()
}

fn figure(b: &mut Builder, e: ElementRef, base: &Url, links: &HtmlLinks) {
    let sec_sel = Selector::parse("section").unwrap();
    let tabular = Selector::parse("table.ltx_tabular").unwrap();
    let img = Selector::parse("img[src], object[data]").unwrap();

    // Some arXiv LaTeXML renderings have an unclosed `<figure>`/`<figure class="ltx_table">` that
    // accidentally wraps subsequent `<section>` elements (including `References` and `Appendix`,
    // e.g. arXiv:2612.11712 `<figure id="S5.tab1">`). When `<figure>` contains `<section>`
    // descendants, emit the figure's own non-section content (tables/images + caption) first and
    // walk all `<section>`-bearing children normally so nothing in the rest of the paper is lost.
    if e.select(&sec_sel).next().is_some() {
        let fig_start = b.blocks.len();
        let caption_el = e
            .children()
            .filter_map(ElementRef::wrap)
            .filter(|c| c.value().name() == "figcaption")
            .last();
        let mut caption = caption_el.and_then(|c| {
            let text = inline_text(b, c, links);
            b.unit(&text)
        });
        let mut fig_images: Vec<String> = Vec::new();
        let mut emitted_figure_block = false;
        let mut trailing_section_children: Vec<ElementRef> = Vec::new();

        for child in e.children().filter_map(ElementRef::wrap) {
            if child.value().name() == "figcaption" {
                continue;
            }
            if child.value().name() == "section" || child.select(&sec_sel).next().is_some() {
                trailing_section_children.push(child);
                continue;
            }
            let top_tables: Vec<ElementRef> = child
                .select(&tabular)
                .filter(|t| {
                    !t.ancestors()
                        .skip(1)
                        .filter_map(ElementRef::wrap)
                        .any(|a| a.value().name() == "table" && has(&a, "ltx_tabular"))
                })
                .collect();
            if !top_tables.is_empty() {
                for t in top_tables {
                    let rows = table_rows(b, t, base, links);
                    if !rows.is_empty() || caption.is_some() {
                        let idx = b.blocks.len();
                        b.blocks.push(Block::Table {
                            caption: caption.take(),
                            rows,
                        });
                        register_elem_anchors(b, t, idx, true);
                        emitted_figure_block = true;
                    }
                }
            } else {
                for i in child.select(&img) {
                    if let Some(src) = resolve_img_src(i, base) {
                        fig_images.push(src);
                    }
                }
            }
        }
        if !fig_images.is_empty() || (!emitted_figure_block && caption.is_some()) {
            b.blocks.push(Block::Figure {
                images: fig_images,
                caption: caption.take(),
            });
            emitted_figure_block = true;
        }
        if emitted_figure_block && b.blocks.len() > fig_start {
            if let Some(id) = e.value().attr("id") {
                b.register_anchor(id, fig_start);
            }
            if let Some(cap) = caption_el {
                register_elem_anchors(b, cap, fig_start, true);
            }
        }
        for child in trailing_section_children {
            block(b, child, base, links);
        }
        return;
    }

    let caption_el = e
        .children()
        .filter_map(ElementRef::wrap)
        .filter(|c| c.value().name() == "figcaption")
        .last();
    // Tables are captioned above the body in papers; read the caption first so ids follow reading order.
    let mut caption = caption_el.and_then(|c| {
        let text = inline_text(b, c, links);
        b.unit(&text)
    });
    let top_tables: Vec<ElementRef> = e
        .select(&tabular)
        .filter(|t| {
            !t.ancestors()
                .skip(1)
                .filter_map(ElementRef::wrap)
                .any(|a| a.value().name() == "table" && has(&a, "ltx_tabular"))
        })
        .collect();
    if !top_tables.is_empty() {
        let is_ltx_figure = has(&e, "ltx_figure");
        let has_transformed = e
            .select(&Selector::parse(".ltx_transformed_outer").unwrap())
            .next()
            .is_some();
        let mut collected_rows: Vec<Vec<Vec<String>>> = Vec::new();
        let mut any_img = false;
        for t in top_tables {
            let rows = table_rows(b, t, base, links);
            if rows.iter().any(|r| r.iter().any(|c| c.contains("⟦IMG:"))) {
                any_img = true;
            }
            collected_rows.push(rows);
        }
        // When arXiv's LaTeXML drops `\includegraphics` inside a `<figure class="ltx_figure">`
        // tabular (leaving 0 images + empty `.ltx_transformed_outer` placeholders, as in DPT
        // Figures 2, 3, and A3), emit an empty `Block::Figure` so PDF figure recovery restores
        // the exact cropped graphic from the paper's PDF!
        let total_rows: usize = collected_rows.iter().map(|r| r.len()).sum();
        // Pictures beside a small table of labels: the table is part of the figure.
        let beside: Vec<String> = if is_ltx_figure && !any_img {
            e.select(&img).filter_map(|i| resolve_img_src(i, base)).collect()
        } else {
            Vec::new()
        };
        if !beside.is_empty() {
            b.blocks.push(Block::Figure { images: beside, caption: caption.take() });
            if has_transformed || total_rows <= 2 {
                return;
            }
        }
        if is_ltx_figure && !any_img && (has_transformed || total_rows <= 2) && caption.is_some() {
            b.blocks.push(Block::Figure {
                images: Vec::new(),
                caption,
            });
            return;
        }
        for rows in collected_rows {
            if !rows.is_empty() || caption.is_some() {
                b.blocks.push(Block::Table {
                    caption: caption.take(),
                    rows,
                });
            }
        }
        return;
    }
    let images: Vec<String> = e
        .select(&img)
        .filter_map(|i| resolve_img_src(i, base))
        .collect();
    if images.is_empty() && caption.is_none() {
        return;
    }
    b.blocks.push(Block::Figure { images, caption });
}

fn bibliography(b: &mut Builder, e: ElementRef, links: &HtmlLinks) {
    let title = Selector::parse(".ltx_title").unwrap();
    let item = Selector::parse("li.ltx_bibitem, ul.ltx_biblist > li, ol.ltx_biblist > li").unwrap();
    let heading = e
        .select(&title)
        .next()
        .map(|t| normalize(&t.text().collect::<String>()))
        .unwrap_or_else(|| "References".into());
    b.heading(2, &heading);
    for (idx, li) in e.select(&item).enumerate() {
        let num = li
            .value()
            .attr("id")
            .and_then(|id| links.bib_nums.get(id).copied())
            .unwrap_or(idx + 1);
        // Flatten bibliography body skipping `.ltx_tag_bibitem` so raw BibTeX tags or duplicate
        // brackets are replaced cleanly with `[1]`, `[2]`, ...
        let mut body = String::new();
        for child in li.children() {
            match child.value() {
                Node::Text(t) => body.push_str(t),
                Node::Element(_) => {
                    let c = ElementRef::wrap(child).unwrap();
                    if has(&c, "ltx_tag_bibitem") || has(&c, "ltx_tag") {
                        continue;
                    }
                    inline(b, c, links, InlineStyle::default(), &mut body);
                }
                _ => {}
            }
        }
        let clean = normalize(&body);
        if !clean.is_empty() {
            let block_idx = b.blocks.len();
            b.fixed(&format!("[{num}] {clean}"), false);
            if b.blocks.len() > block_idx {
                if let Some(id) = li.value().attr("id") {
                    b.register_anchor(id, block_idx);
                }
                b.register_anchor(&format!("ref-{num}"), block_idx);
            }
        }
    }
}

pub fn parse_html(html: &str, base: &Url) -> Option<Builder> {
    let doc = Html::parse_document(html);
    let article = doc
        .select(&Selector::parse("article.ltx_document").unwrap())
        .next()?;
    let mut bib_nums: HashMap<String, usize> = HashMap::new();
    let bib_sel =
        Selector::parse("li.ltx_bibitem[id], ul.ltx_biblist > li[id], ol.ltx_biblist > li[id]")
            .unwrap();
    for (idx, li) in article.select(&bib_sel).enumerate() {
        if let Some(id) = li.value().attr("id") {
            bib_nums.insert(id.to_string(), idx + 1);
        }
    }
    let mut known_ids: HashSet<String> = HashSet::new();
    let id_sel = Selector::parse("[id]").unwrap();
    for el in article.select(&id_sel) {
        if let Some(id) = el.value().attr("id") {
            let trimmed = id.trim();
            if !trimmed.is_empty() {
                known_ids.insert(trimmed.to_string());
            }
        }
    }
    let links = HtmlLinks {
        bib_nums,
        known_ids,
    };
    let mut b = Builder::default();
    walk(&mut b, article, base, &links);
    (b.translatable_count() > 0).then_some(b)
}

fn image_mime(url: &str, header: Option<&str>) -> &'static str {
    let lower = url.to_lowercase();
    match header.unwrap_or("") {
        h if h.starts_with("image/png") => "image/png",
        h if h.starts_with("image/jpeg") => "image/jpeg",
        h if h.starts_with("image/gif") => "image/gif",
        h if h.starts_with("image/svg") => "image/svg+xml",
        h if h.starts_with("image/webp") => "image/webp",
        _ if lower.ends_with(".jpg") || lower.ends_with(".jpeg") => "image/jpeg",
        _ if lower.ends_with(".gif") => "image/gif",
        _ if lower.ends_with(".svg") => "image/svg+xml",
        _ => "image/png",
    }
}

fn download_image(http: &reqwest::blocking::Client, url: &str) -> Option<String> {
    let parsed = Url::parse(url).ok()?;
    if parsed.scheme() != "https" || parsed.host_str()? != "arxiv.org" {
        return None;
    }
    let resp = http.get(url).send().ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let mime = image_mime(
        url,
        resp.headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
    );
    let bytes = read_capped(resp, MAX_IMAGE).ok()?;
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{mime};base64,{data}"))
}

/// Collects all `⟦IMG:<src>⟧` and `⟦ICON:<src>⟧` URLs embedded inside a table cell string.
fn cell_image_urls(cell: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = cell;
    while let Some((start, prefix_len)) = [
        rest.find("⟦IMG:").map(|i| (i, "⟦IMG:".len())),
        rest.find("⟦ICON:").map(|i| (i, "⟦ICON:".len())),
    ]
    .into_iter()
    .flatten()
    .min_by_key(|(i, _)| *i)
    {
        let after = &rest[start + prefix_len..];
        let Some(end) = after.find('⟧') else {
            break;
        };
        let url = &after[..end];
        if !url.is_empty() {
            out.push(url);
        }
        rest = &after[end + '⟧'.len_utf8()..];
    }
    out
}

/// Replaces `⟦IMG:<url>⟧` and `⟦ICON:<url>⟧` tokens in `cell` using `map`.
fn replace_cell_images(cell: &str, map: &HashMap<String, String>) -> String {
    if !cell.contains("⟦IMG:") && !cell.contains("⟦ICON:") {
        return cell.to_string();
    }
    let mut out = String::with_capacity(cell.len());
    let mut rest = cell;
    while let Some((start, prefix)) = [
        rest.find("⟦IMG:").map(|i| (i, "⟦IMG:")),
        rest.find("⟦ICON:").map(|i| (i, "⟦ICON:")),
    ]
    .into_iter()
    .flatten()
    .min_by_key(|(i, _)| *i)
    {
        out.push_str(&rest[..start]);
        let after = &rest[start + prefix.len()..];
        let Some(end) = after.find('⟧') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let url = &after[..end];
        out.push_str(prefix);
        out.push_str(map.get(url).map(String::as_str).unwrap_or(url));
        out.push('⟧');
        rest = &after[end + '⟧'.len_utf8()..];
    }
    out.push_str(rest);
    out
}

/// Inlines figure and table-cell images as data URIs so a saved paper opens offline.
fn embed_images(http: &reqwest::blocking::Client, doc: &mut Doc) {
    let mut urls: Vec<String> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for b in &doc.blocks {
        match b {
            Block::Figure { images, .. } => {
                for s in images {
                    if !s.starts_with("data:") && !s.is_empty() && seen.insert(s.clone()) {
                        urls.push(s.clone());
                    }
                }
            }
            Block::Table { rows, .. } => {
                for row in rows {
                    for cell in row {
                        for url in cell_image_urls(cell) {
                            if !url.starts_with("data:") && seen.insert(url.to_string()) {
                                urls.push(url.to_string());
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    if urls.is_empty() {
        return;
    }
    let mut downloaded: Vec<(String, Option<String>)> =
        urls.into_iter().map(|u| (u, None)).collect();
    for chunk in downloaded.chunks_mut(8) {
        std::thread::scope(|scope| {
            for slot in chunk.iter_mut() {
                scope.spawn(move || {
                    slot.1 = download_image(http, &slot.0);
                });
            }
        });
    }
    let map: HashMap<String, String> = downloaded
        .into_iter()
        .filter_map(|(u, d)| d.map(|data| (u, data)))
        .collect();
    if map.is_empty() {
        return;
    }
    for b in &mut doc.blocks {
        match b {
            Block::Figure { images, .. } => {
                for slot in images.iter_mut() {
                    if let Some(data) = map.get(slot.as_str()) {
                        *slot = data.clone();
                    }
                }
            }
            Block::Table { rows, .. } => {
                for row in rows.iter_mut() {
                    for cell in row.iter_mut() {
                        if cell.contains("⟦IMG:") || cell.contains("⟦ICON:") {
                            *cell = replace_cell_images(cell, &map);
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

/// Repairs any `Block::Figure` with missing images (e.g. LaTeXML dropped `\includegraphics`) by
/// cropping the matching figure region directly from `pdf_bytes` via macOS PDFKit.
pub fn repair_missing_figures_from_pdf(doc: &mut Doc, pdf_bytes: &[u8]) -> usize {
    let missing: Vec<(usize, String)> = doc
        .blocks
        .iter()
        .enumerate()
        .filter_map(|(idx, b)| match b {
            Block::Figure {
                images,
                caption: Some(cap),
            } if images.is_empty() => Some((idx, cap.sentences.join(" "))),
            _ => None,
        })
        .collect();
    if missing.is_empty() {
        return 0;
    }
    let recovered = crate::pdfkit::extract_figure_images_by_captions(pdf_bytes, &missing);
    let mut fixed = 0usize;
    for (idx, data_uri) in recovered {
        if let Some(Block::Figure { images, .. }) = doc.blocks.get_mut(idx) {
            if images.is_empty() {
                images.push(data_uri);
                fixed += 1;
            }
        }
    }
    fixed
}

/// True when `doc` already contains a populated References / Bibliography section.
pub fn has_references_section(doc: &Doc) -> bool {
    let mut in_refs = false;
    let mut count = 0usize;
    for b in &doc.blocks {
        match b {
            Block::Heading { unit, .. } => {
                let t = unit
                    .sentences
                    .join(" ")
                    .trim()
                    .trim_matches(['*', '_', ':'])
                    .trim()
                    .to_lowercase();
                if t == "references" || t == "bibliography" || t.ends_with(" references") {
                    in_refs = true;
                } else if in_refs {
                    break;
                }
            }
            Block::Static { text, code: false } if in_refs && !text.trim().is_empty() => {
                count += 1;
            }
            Block::Para { unit } if in_refs && !unit.sentences.is_empty() => {
                count += 1;
            }
            _ => {}
        }
    }
    count >= 2
}

/// True when body paragraphs contain multiple bracketed BibTeX-style citekeys (e.g.
/// `[roberts2021hypersim]`, `[wang2019irs]`), indicating LaTeXML failed to resolve `.bbl`.
pub fn has_unresolved_bibtex_cites(doc: &Doc) -> bool {
    let mut hits = 0usize;
    for b in &doc.blocks {
        let sents: &[String] = match b {
            Block::Para { unit } => &unit.sentences,
            Block::Figure {
                caption: Some(cap), ..
            }
            | Block::Table {
                caption: Some(cap), ..
            } => &cap.sentences,
            _ => continue,
        };
        for s in sents {
            let mut rest = s.as_str();
            while let Some(open) = rest.find('[') {
                let after = &rest[open + 1..];
                let Some(close) = after.find(']') else {
                    break;
                };
                let inner = after[..close].trim();
                if inner.len() >= 5
                    && inner.len() <= 48
                    && !inner.chars().any(char::is_whitespace)
                    && inner.chars().any(|c| c.is_ascii_alphabetic())
                    && inner.chars().any(|c| c.is_ascii_digit())
                    && inner
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ':' | '.'))
                {
                    hits += 1;
                    if hits >= 2 {
                        return true;
                    }
                }
                rest = &after[close + 1..];
            }
        }
    }
    false
}

/// If arXiv HTML dropped `\bibliography` (common when LaTeXML cannot find `.bbl`), extracts the
/// References section from `pdf_bytes` and appends it to `doc` so inline `[bibkey]` citations can
/// resolve to numbered `[N]` links.
pub fn repair_missing_references_from_pdf(doc: &mut Doc, pdf_bytes: &[u8]) -> usize {
    if has_references_section(doc) {
        return 0;
    }
    let Ok(builder) = crate::pdf::parse(pdf_bytes) else {
        return 0;
    };
    let pdf_doc = builder.finish(doc.id.clone(), &doc.source);
    let mut in_refs = false;
    let mut entries: Vec<String> = Vec::new();
    for b in &pdf_doc.blocks {
        match b {
            Block::Heading { unit, level } => {
                let t = unit
                    .sentences
                    .join(" ")
                    .trim()
                    .trim_matches(['*', '_', ':', '.'])
                    .trim()
                    .to_lowercase();
                if t == "references" || t == "bibliography" || t.ends_with(" references") {
                    in_refs = true;
                } else if in_refs && (*level <= 2 || t.starts_with("appendix") || t.starts_with("supplementary")) {
                    break;
                }
            }
            Block::Static { text, code: false } if in_refs => {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    entries.push(trimmed.to_string());
                }
            }
            Block::Para { unit } if in_refs => {
                let joined = unit.sentences.join(" ");
                let trimmed = joined.trim();
                if !trimmed.is_empty() {
                    entries.push(trimmed.to_string());
                }
            }
            _ => {}
        }
    }
    if entries.is_empty() {
        return 0;
    }
    let next_uid = doc
        .units()
        .into_iter()
        .map(|u| u.id)
        .max()
        .map(|m| m + 1)
        .unwrap_or(0);
    doc.blocks.push(Block::Heading {
        level: 2,
        unit: crate::model::Unit {
            id: next_uid,
            sentences: vec!["References".to_string()],
        },
    });
    let added = entries.len();
    for e in entries {
        doc.blocks.push(Block::Static {
            text: e,
            code: false,
        });
    }
    added
}

/// If arXiv HTML left any `<figure>` with 0 images (common when LaTeXML chokes on `\adjustbox`
/// / `\resizebox` subfigure tables) or dropped `\bibliography` leaving raw `[bibkey]` citations,
/// downloads the arXiv PDF once and repairs both figures and missing references.
fn repair_missing_figures_from_arxiv_pdf(
    http: &reqwest::blocking::Client,
    id: &str,
    doc: &mut Doc,
    pdf: Option<&[u8]>,
) {
    let needs_fig_repair = doc.blocks.iter().any(|b| {
        matches!(
            b,
            Block::Figure {
                images,
                caption: Some(_),
            } if images.is_empty()
        )
    });
    let needs_ref_repair = !has_references_section(doc) && has_unresolved_bibtex_cites(doc);
    if !needs_fig_repair && !needs_ref_repair {
        return;
    }
    let downloaded = || {
        let resp = http.get(format!("https://arxiv.org/pdf/{id}.pdf")).timeout(Duration::from_secs(30)).send().ok()?;
        read_capped(resp.error_for_status().ok()?, MAX_PDF).ok()
    };
    let Some(pdf_bytes) = pdf.map(|b| b.to_vec()).or_else(downloaded) else {
        return;
    };
    if needs_fig_repair {
        repair_missing_figures_from_pdf(doc, &pdf_bytes);
    }
    if needs_ref_repair {
        repair_missing_references_from_pdf(doc, &pdf_bytes);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Block;

    #[test]
    fn words_beside_an_equation_are_kept() {
        let html = r#"<article class="ltx_document"><h1 class="ltx_title ltx_title_document">T</h1><section class="ltx_section"><h2 class="ltx_title ltx_title_section">1 A</h2>
<div class="ltx_para"><p class="ltx_p">Some text that comes before the equation.</p><table class="ltx_equationgroup"><tbody><tr class="ltx_equation ltx_eqn_row">
<td class="ltx_eqn_cell"><span class="ltx_text ltx_markedasmath">Read</span></td><td class="ltx_eqn_cell"><math alttext="\displaystyle:a\rightarrow b."></math></td>
<td><span class="ltx_tag ltx_tag_equation">(1)</span></td></tr></tbody></table></div></section></article>"#;
        let doc = parse_html(html, &Url::parse("https://arxiv.org/html/2101.00001").unwrap()).unwrap().finish("arxiv-2101.00001".into(), "arXiv:2101.00001");
        let tex = doc.blocks.iter().find_map(|b| if let Block::Equation { tex, .. } = b { Some(tex.clone()) } else { None }).unwrap();
        assert_eq!(tex, [r"\text{Read} \displaystyle:a\rightarrow b. \tag{1}"]);
    }

    #[test]
    fn an_id_on_the_first_page_counts_only_with_its_title() {
        let page = "GR00T 2: Scaling Robot Foun-\ndation Models for Dexterity\nWe follow π0 (arXiv:2410.24164).";
        assert!(title_is_on_page("GR00T 2: Scaling Robot Foundation Models for Dexterity", page));
        assert!(title_is_on_page("Scaling Robot Foundation Models ⟦M0⟧", page));
        assert!(!title_is_on_page("A Vision-Language-Action Flow Model for General Robot Control", page));
    }

    #[test]
    fn the_title_comes_from_the_abstract_page() {
        let page = r#"<html><head><meta name="citation_title" content="Attention &amp;
  Friends" /></head></html>"#;
        assert_eq!(title_on_page(page).as_deref(), Some("Attention & Friends"));
        assert_eq!(title_on_page("<html></html>"), None);
    }

    #[test]
    fn parses_ids_and_urls() {
        for (input, want) in [
            ("1706.03762", Some("1706.03762")),
            ("arXiv:1706.03762v7", Some("1706.03762v7")),
            ("https://arxiv.org/abs/2310.06825", Some("2310.06825")),
            (
                "https://arxiv.org/pdf/2310.06825v1.pdf",
                Some("2310.06825v1"),
            ),
            ("https://arxiv.org/html/2310.06825v1/", Some("2310.06825v1")),
            ("hep-th/9901001", Some("hep-th/9901001")),
            ("https://evil.example/abs/1706.03762", None),
            ("hello", None),
        ] {
            assert_eq!(parse_id(input).as_deref(), want, "{input}");
        }
    }

    const SAMPLE: &str = r#"<html><body><article class="ltx_document">
<h1 class="ltx_title ltx_title_document">A Paper<span class="ltx_note">thanks</span></h1>
<div class="ltx_authors">Someone</div>
<div class="ltx_abstract"><h6 class="ltx_title ltx_title_abstract">Abstract</h6>
<p class="ltx_p">We study <math alttext="x^{2}" display="inline"><mi>x</mi></math>. It works.</p></div>
<section class="ltx_section"><h2 class="ltx_title ltx_title_section"><span class="ltx_tag">1 </span>Intro</h2>
<div class="ltx_para"><p class="ltx_p">See Fig. 1 for details<span class="ltx_note">footnote text</span>.</p>
<table class="ltx_equation ltx_eqn_table"><tbody><tr class="ltx_equation ltx_eqn_row">
<td><math alttext="a=b" display="block"></math></td><td><span class="ltx_tag ltx_tag_equation">(1)</span></td></tr></tbody></table></div>
<ul class="ltx_itemize"><li class="ltx_item"><span class="ltx_tag ltx_tag_item">•</span><div class="ltx_para"><p class="ltx_p">Item one.</p></div></li></ul>
<figure class="ltx_figure"><img src="2301.00001v1/x1.png"><object type="image/svg+xml" data="2301.00001v1/x2.svg"></object><figcaption>Figure 1: A plot.</figcaption></figure>
<figure class="ltx_table"><figcaption>Table 1: Numbers.</figcaption><table class="ltx_tabular"><tr><th>A</th><td>1</td></tr></table></figure>
</section>
<section class="ltx_bibliography"><h2 class="ltx_title">References</h2><ul><li class="ltx_bibitem">[1] Doe. A book.</li></ul></section>
</article></body></html>"#;

    #[test]
    fn parses_latexml_structure() {
        let base = Url::parse("https://arxiv.org/html/2301.00001").unwrap();
        let b = parse_html(SAMPLE, &base).unwrap();
        assert_eq!(b.title, "A Paper");
        assert_eq!(b.math, vec!["x^{2}"]);
        let kinds: Vec<&str> = b
            .blocks
            .iter()
            .map(|b| match b {
                Block::Heading { .. } => "h",
                Block::Para { .. } => "p",
                Block::Static { .. } => "s",
                Block::Figure { .. } => "f",
                Block::Equation { .. } => "e",
                Block::Table { .. } => "t",
            })
            .collect();
        assert_eq!(
            kinds,
            vec!["h", "h", "p", "h", "p", "e", "p", "f", "t", "h", "s"]
        );
        let Block::Para { unit } = &b.blocks[2] else {
            panic!()
        };
        assert_eq!(unit.sentences, vec!["We study ⟦M0⟧.", "It works."]);
        let Block::Para { unit } = &b.blocks[4] else {
            panic!()
        };
        assert_eq!(unit.sentences, vec!["See Fig. 1 for details."]);
        let Block::Equation { tex, .. } = &b.blocks[5] else {
            panic!()
        };
        assert_eq!(tex, &vec!["a=b \\tag{1}".to_string()]);
        let Block::Para { unit } = &b.blocks[6] else {
            panic!()
        };
        assert_eq!(unit.sentences, vec!["• Item one."]);
        let Block::Figure { images, caption } = &b.blocks[7] else {
            panic!()
        };
        assert_eq!(
            images,
            &vec![
                "https://arxiv.org/html/2301.00001v1/x1.png".to_string(),
                "https://arxiv.org/html/2301.00001v1/x2.svg".to_string()
            ]
        );
        assert_eq!(
            caption.as_ref().unwrap().sentences,
            vec!["Figure 1: A plot."]
        );
        let Block::Table { rows, .. } = &b.blocks[8] else {
            panic!()
        };
        assert_eq!(rows, &vec![vec!["A".to_string(), "1".to_string()]]);
    }

    #[test]
    fn preserves_inline_html_formatting() {
        let html = r#"<html><body><article class="ltx_document">
<h1 class="ltx_title ltx_title_document"><span class="ltx_font_bold">Bold Title</span></h1>
<p class="ltx_p"><span class="ltx_title_runin ltx_font_bold">Training objectives.</span> We optimize <em>smooth</em> loss with <code>AdamW</code> and <strong>strong</strong> priors.</p>
</article></body></html>"#;
        let base = Url::parse("https://arxiv.org/html/2501.00001").unwrap();
        let b = parse_html(html, &base).unwrap();
        assert_eq!(b.title, "Bold Title");
        let Block::Para { unit } = &b.blocks[1] else {
            panic!()
        };
        assert_eq!(
            unit.sentences,
            vec![
                "**Training objectives.**",
                "We optimize *smooth* loss with `AdamW` and **strong** priors."
            ]
        );
    }

    #[test]
    fn preserves_images_inside_tabular_figures() {
        let html = r#"<html><body><article class="ltx_document">
<h1 class="ltx_title ltx_title_document">DPT</h1>
<figure class="ltx_figure">
  <table class="ltx_tabular">
    <tr><th>Input</th><th>MiDaS (MIX 6)</th><th>DPT-Hybrid</th><th>DPT-Large</th></tr>
    <tr>
      <td><img src="2103.13413v2/x1.png"></td>
      <td><img src="2103.13413v2/x2.png"></td>
      <td><img src="2103.13413v2/x3.png"></td>
      <td><img src="2103.13413v2/x4.png"></td>
    </tr>
  </table>
  <figcaption>Figure 2: Monocular depth estimation.</figcaption>
</figure>
</article></body></html>"#;
        let base = Url::parse("https://arxiv.org/html/2103.13413v2/").unwrap();
        let b = parse_html(html, &base).unwrap();
        let table = b.blocks.iter().find_map(|blk| match blk {
            Block::Table { rows, caption } => Some((rows, caption)),
            _ => None,
        });
        let (rows, caption) = table.expect("expected Block::Table");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0], vec!["Input", "MiDaS (MIX 6)", "DPT-Hybrid", "DPT-Large"]);
        assert_eq!(
            rows[1],
            vec![
                "⟦IMG:https://arxiv.org/html/2103.13413v2/2103.13413v2/x1.png⟧",
                "⟦IMG:https://arxiv.org/html/2103.13413v2/2103.13413v2/x2.png⟧",
                "⟦IMG:https://arxiv.org/html/2103.13413v2/2103.13413v2/x3.png⟧",
                "⟦IMG:https://arxiv.org/html/2103.13413v2/2103.13413v2/x4.png⟧",
            ]
        );
        assert!(caption.is_some());
    }

    #[test]
    fn keeps_the_picture_of_a_figure_with_a_row_of_labels() {
        let html = r#"<article class="ltx_document"><h1 class="ltx_title_document">T</h1>
<figure id="F5" class="ltx_figure"><div class="ltx_flex_figure">
  <div class="ltx_flex_cell"><table class="ltx_tabular"><tr><td>Full slice</td><td>Ours</td></tr></table></div>
  <div class="ltx_flex_cell"><img src="cmp.jpg" width="600" height="200"></div>
</div><figcaption>Figure 5: Comparison.</figcaption></figure></article>"#;
        let b = parse_html(html, &Url::parse("https://arxiv.org/html/2612.00001v1/").unwrap()).unwrap();
        let figs: Vec<_> = b.blocks.iter().filter_map(|x| if let Block::Figure { images, caption } = x { Some((images, caption)) } else { None }).collect();
        assert_eq!(figs.len(), 1);
        assert!(figs[0].0.len() == 1 && figs[0].0[0].ends_with("cmp.jpg"));
        assert!(figs[0].1.as_ref().unwrap().sentences[0].contains("Figure 5"));
    }

    #[test]
    fn converts_broken_latexml_transformed_figure_table_to_recoverable_figure() {
        let html = r#"<html><body><article class="ltx_document">
<h1 class="ltx_title ltx_title_document">DPT</h1>
<figure id="S4.F2" class="ltx_figure">
  <table class="ltx_tabular">
    <tr><td>Input</td><td>MiDaS (MIX 6)</td><td>DPT-Hybrid</td><td>DPT-Large</td></tr>
    <tr>
      <td><div class="ltx_transformed_outer"><span class="ltx_text" style="width:0.0pt;"></span></div></td>
      <td><div class="ltx_transformed_outer"><span class="ltx_text" style="width:0.0pt;"></span></div></td>
    </tr>
  </table>
  <figcaption>Figure 2: Sample results for monocular depth estimation.</figcaption>
</figure>
</article></body></html>"#;
        let base = Url::parse("https://arxiv.org/html/paper").unwrap();
        let b = parse_html(html, &base).unwrap();
        let fig = b.blocks.iter().find_map(|blk| match blk {
            Block::Figure { images, caption } => Some((images, caption)),
            _ => None,
        });
        let (images, caption) = fig.expect("broken ltx_figure table should become Block::Figure for PDF recovery");
        assert!(images.is_empty());
        assert!(caption.as_ref().unwrap().sentences[0].contains("Figure 2"));
    }

    #[test]
    fn normalizes_bibtex_keys_including_full_url_href_and_yearless_keys() {
        let html = r##"<html><body><article class="ltx_document">
<h1 class="ltx_title ltx_title_document">Depth</h1>
<p class="ltx_p">Datasets: Hypersim <cite class="ltx_cite">[<a class="ltx_ref" href="https://arxiv.org/html/2504.00001#bib.bib1">roberts2021hypersim</a>]</cite>, MVSSynth <cite class="ltx_cite">[<a class="ltx_ref" href="#bib.bib2">DeepMVS</a>]</cite>, ReplicaGSO <cite class="ltx_cite">[<a class="ltx_ref" href="#bib.bib3">replica19arxiv</a>]</cite>.</p>
<section class="ltx_bibliography"><h2 class="ltx_title">References</h2><ul>
  <li id="bib.bib1" class="ltx_bibitem"><span class="ltx_tag ltx_tag_bibitem">[roberts2021hypersim]</span> Roberts et al. Hypersim, 2021.</li>
  <li id="bib.bib2" class="ltx_bibitem"><span class="ltx_tag ltx_tag_bibitem">[DeepMVS]</span> Huang et al. DeepMVS, 2018.</li>
  <li id="bib.bib3" class="ltx_bibitem"><span class="ltx_tag ltx_tag_bibitem">[replica19arxiv]</span> Straub et al. The Replica Dataset, 2019.</li>
</ul></section>
</article></body></html>"##;
        let base = Url::parse("https://arxiv.org/html/paper").unwrap();
        let doc = parse_html(html, &base).unwrap().finish("arxiv-2504.00001".into(), "arXiv:2504.00001");
        let Block::Para { unit } = &doc.blocks[1] else {
            panic!()
        };
        assert_eq!(unit.sentences, vec!["Datasets: Hypersim [1], MVSSynth [2], ReplicaGSO [3]."]);
        assert!(has_references_section(&doc));
        assert!(!has_unresolved_bibtex_cites(&doc));
    }

    #[test]
    fn preserves_internal_html_anchors_and_links() {
        let html = r##"<html><body><article class="ltx_document">
<h1 class="ltx_title ltx_title_document">Demo</h1>
<section id="S1"><h2 class="ltx_title ltx_title_section">1 Introduction</h2>
<p class="ltx_p">See <a class="ltx_ref" href="#S1.F2">Fig. 2</a> and <a class="ltx_ref" href="https://arxiv.org/html/2504.00001#S2">Sec. 2</a> and <a href="https://github.com/org/repo">Code</a>.</p>
<figure id="S1.F2" class="ltx_figure"><img src="fig2.png"><figcaption>Figure 2: Architecture.</figcaption></figure>
</section>
<section id="S2"><h2 class="ltx_title ltx_title_section">2 Method</h2>
<p class="ltx_p">Method text.</p>
</section>
</article></body></html>"##;
        let base = Url::parse("https://arxiv.org/html/2504.00001").unwrap();
        let doc = parse_html(html, &base).unwrap().finish("arxiv-2504.00001".into(), "arXiv:2504.00001");
        let Block::Para { unit } = &doc.blocks[2] else {
            panic!()
        };
        assert_eq!(
            unit.sentences,
            vec!["See [Fig. 2](#S1.F2) and [Sec. 2](#S2) and [Code](https://github.com/org/repo)."]
        );
        assert_eq!(doc.anchors.get("S1.F2"), Some(&3));
        assert_eq!(doc.anchors.get("S2"), Some(&4));
    }

    #[test]
    fn recovers_sections_and_references_trapped_inside_unclosed_latexml_figure() {
        let html = r##"<html><body><article class="ltx_document">
<h1 class="ltx_title ltx_title_document">Code Any Shape</h1>
<section id="S1"><h2 class="ltx_title ltx_title_section">1 Introduction</h2>
<p class="ltx_p">From LRMs <cite class="ltx_cite">[<a class="ltx_ref" href="#bib.bib1">1</a>]</cite> to <a class="ltx_ref" href="#S5.tab1">Table 2</a>.</p>
</section>
<section id="S5"><h2 class="ltx_title ltx_title_section">5 Method</h2>
<figure id="S5.tab1" class="ltx_table">
  <div class="ltx_flex_figure"><table class="ltx_tabular"><tr><td>A</td><td>1.0</td></tr></table></div>
  <figcaption class="ltx_caption">Table 2: Main results.</figcaption>
  <div class="ltx_flex_figure"><div class="ltx_flex_cell">
    <section id="S6" class="ltx_section"><h2 class="ltx_title ltx_title_section">6 Experiments</h2><p class="ltx_p">Great results.</p></section>
    <section id="bib" class="ltx_bibliography"><h2 class="ltx_title">References</h2><ul class="ltx_biblist">
      <li id="bib.bib1" class="ltx_bibitem"><span class="ltx_tag_bibitem">[1]</span> Hong et al. LRM, 2024.</li>
      <li id="bib.bib2" class="ltx_bibitem"><span class="ltx_tag_bibitem">[2]</span> Xiang et al. TRELLIS, 2024.</li>
    </ul></section>
  </div></div>
</figure>
</section>
</article></body></html>"##;
        let base = Url::parse("https://arxiv.org/html/2612.11712").unwrap();
        let doc = parse_html(html, &base).unwrap().finish("arxiv-2612.11712".into(), "arXiv:2612.11712");
        assert!(has_references_section(&doc));
        assert!(doc.blocks.iter().any(|b| matches!(b, Block::Table { .. })));
        assert!(doc.blocks.iter().any(|b| matches!(b, Block::Heading { unit, .. } if unit.sentences[0].contains("6 Experiments"))));
        assert!(doc.blocks.iter().any(|b| matches!(b, Block::Static { text, .. } if text.contains("[1] Hong et al."))));
        assert!(doc.anchors.contains_key("S5.tab1"));
        assert!(doc.anchors.contains_key("S6"));
        assert!(doc.anchors.contains_key("bib.bib1"));
        assert_ne!(doc.anchors.get("S5.tab1"), doc.anchors.get("S6"));
    }

    #[test]
    fn a_paper_that_is_here_opens_without_asking_arxiv() {
        let root = std::env::temp_dir().join(format!("readdikulus-here-{}", std::process::id()));
        let library = crate::library::Library::open(root.clone()).unwrap();
        assert!(library.meta("arxiv-hep-th_9901001").is_none());
        let doc = parse_html(r#"<article class="ltx_document"><h1 class="ltx_title ltx_title_document">Here</h1><div class="ltx_para"><p class="ltx_p">Some text.</p></div></article>"#, &Url::parse("https://arxiv.org/html/x").unwrap())
            .unwrap()
            .finish("arxiv-hep-th_9901001".into(), "arXiv:hep-th/9901001");
        library.save(&doc).unwrap();
        let meta = open_pdf_first(&library, "hep-th/9901001", Some("Another title")).unwrap();
        assert_eq!((meta.id.as_str(), meta.title.as_str()), ("arxiv-hep-th_9901001", "Here"));
        assert!(!library.pdf_cache_path(&meta.id).unwrap().exists());
        let _ = std::fs::remove_dir_all(root);
    }

    /// Times opening papers: `cargo test --release --lib live_open_times -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn live_open_times() {
        let root = std::env::temp_dir().join(format!("readdikulus-open-{}", std::process::id()));
        let library = crate::library::Library::open(root.clone()).unwrap();
        for id in ["2612.39780", "1706.03762", "2612.39779", "2303.08774"] {
            let t = std::time::Instant::now();
            let meta = open_pdf_first(&library, id, None).unwrap();
            let shown = t.elapsed();
            let pdf = std::fs::read(library.pdf_cache_path(&meta.id).unwrap()).unwrap();
            let t = std::time::Instant::now();
            let doc = fetch_with(id, Some(&pdf)).unwrap();
            println!("{id}: pages {shown:?}, text {:?} ({} blocks, {}) {}", t.elapsed(), doc.blocks.len(), doc.source, meta.title);
        }
        let _ = std::fs::remove_dir_all(root);
    }
}
