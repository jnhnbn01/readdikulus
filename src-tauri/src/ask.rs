//! Questions about the open paper, answered by Claude with the paper text as context.

use crate::lang::Lang;
use crate::model::{Block, Doc, Unit};
use crate::recommend::Turn;
use crate::translate;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::sync::atomic::AtomicBool;

const HISTORY_TURNS: usize = 8;
const TURN_CHARS: usize = 1500;
const PAPER_CHARS: usize = 60_000;
const QUOTE_CHARS: usize = 4000;

/// Longest selection the quick translation takes; longer passages go through a question.
pub const GLOSS_MAX: usize = 300;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Gloss {
    pub translation: String,
    #[serde(default)]
    pub note: String,
}

/// A quick translation of a selected word or short passage, read in its sentence, in `lang`.
pub fn gloss(
    backend: &crate::llm::Backend,
    text: &str,
    context: &str,
    lang: Lang,
) -> Result<Gloss, String> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > GLOSS_MAX {
        return Err("Select a word or a short passage to translate".into());
    }
    let input = serde_json::json!({ "text": text, "context": clip(context.trim(), 1200) });
    let prompt = crate::prompts::with_json_guard(
        crate::prompts::effective(crate::prompts::PromptId::Gloss, lang),
        "\"translation\"",
        r#"Reply with ONLY this JSON: {"translation": string, "note": string}"#,
    );
    let reply = backend.complete(&prompt, &input.to_string(), &AtomicBool::new(false))?;
    let g: Gloss = translate::extract_json(&reply)
        .and_then(|j| serde_json::from_str(j).ok())
        .ok_or_else(|| "No translation came back. Try again".to_string())?;
    let translation = g.translation.trim().to_string();
    if translation.is_empty() {
        return Err("No translation came back. Try again".into());
    }
    Ok(Gloss {
        translation,
        note: g.note.trim().to_string(),
    })
}

/// The system prompt for questions, answered in `lang`.
fn ask_prompt(lang: Lang) -> Cow<'static, str> {
    Cow::Owned(crate::prompts::effective(crate::prompts::PromptId::Ask, lang))
}

/// The system prompt for the summary post, written in `lang`.
fn summary_prompt(lang: Lang) -> Cow<'static, str> {
    Cow::Owned(crate::prompts::effective(crate::prompts::PromptId::Summary, lang))
}

#[derive(Serialize)]
struct Paper<'a> {
    title: &'a str,
    text: String,
}

#[derive(Serialize)]
struct Input<'a> {
    paper: Option<Paper<'a>>,
    selection: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    annotations: Vec<String>,
    history: Vec<Turn>,
    question: &'a str,
}

fn clip(s: &str, n: usize) -> String {
    match s.char_indices().nth(n) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_string(),
    }
}

fn recent(history: &[Turn]) -> Vec<Turn> {
    let skip = history.len().saturating_sub(HISTORY_TURNS);
    history[skip..]
        .iter()
        .map(|t| Turn {
            role: t.role.clone(),
            text: clip(&t.text, TURN_CHARS),
        })
        .collect()
}

/// Replaces `⟦M<n>⟧` placeholders with `$tex$`. Unknown indexes are left as they are.
fn restore_math(text: &str, math: &[String]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("⟦M") {
        out.push_str(&rest[..start]);
        let after = &rest[start + "⟦M".len()..];
        let tex = after
            .find('⟧')
            .and_then(|end| Some((end, after[..end].parse::<usize>().ok()?)))
            .and_then(|(end, i)| Some((end, math.get(i)?)));
        match tex {
            Some((end, tex)) => {
                out.push('$');
                out.push_str(tex);
                out.push('$');
                rest = &after[end + '⟧'.len_utf8()..];
            }
            None => {
                out.push_str("⟦M");
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn unit_text(unit: &Unit, math: &[String]) -> String {
    restore_math(&unit.sentences.join(" "), math)
}

/// The paper as plain text: one block per paragraph, headings on their own lines.
pub fn paper_text(doc: &Doc) -> String {
    let m = &doc.math;
    let mut parts: Vec<String> = Vec::new();
    for b in &doc.blocks {
        let part = match b {
            Block::Heading { unit, .. } | Block::Para { unit } => unit_text(unit, m),
            Block::Static { text, .. } => restore_math(text, m),
            Block::Figure { caption, .. } => match caption {
                Some(c) => unit_text(c, m),
                None => continue,
            },
            Block::Equation { tex } => format!("$${}$$", tex.join(" \\\\ ")),
            Block::Table { caption, rows } => {
                let mut lines: Vec<String> = caption.iter().map(|c| unit_text(c, m)).collect();
                lines.extend(rows.iter().map(|r| restore_math(&r.join(" | "), m)));
                lines.join("\n")
            }
        };
        if !part.trim().is_empty() {
            parts.push(part);
        }
    }
    parts.join("\n\n")
}

/// Byte offset of the `n`th char, or the end of the string.
fn byte_at(s: &str, n: usize) -> usize {
    s.char_indices().nth(n).map_or(s.len(), |(i, _)| i)
}

/// Caps the text at `cap` chars. When the selection appears past the cap, keeps a window of
/// `cap` chars around it instead of the beginning.
fn fit(text: &str, quote: Option<&str>, cap: usize) -> String {
    let total = text.chars().count();
    if total <= cap {
        return text.to_string();
    }
    let found = quote
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .and_then(|q| text.find(q).map(|at| (at, q.len())));
    if let Some((at, len)) = found {
        let begin = text[..at].chars().count();
        let end = begin + text[at..at + len].chars().count();
        if end > cap {
            let quote_chars = end - begin;
            let start = begin
                .saturating_sub(cap.saturating_sub(quote_chars) / 2)
                .min(total - cap);
            let (a, b) = (byte_at(text, start), byte_at(text, start + cap));
            let tail = if b < text.len() { "\n…" } else { "" };
            return format!("…\n{}{tail}", &text[a..b]);
        }
    }
    format!("{}\n…", &text[..byte_at(text, cap)])
}

/// Answers a question about `doc` (or a general one when `doc` is `None`) in `lang`.
pub fn ask(
    backend: &crate::llm::Backend,
    doc: Option<&Doc>,
    question: &str,
    quote: Option<&str>,
    history: &[Turn],
    lang: Lang,
) -> Result<String, String> {
    ask_stream(backend, doc, question, quote, &[], history, lang, |_| {})
}

/// [`ask`], calling `on_delta` with each piece of the answer as Claude writes it.
pub fn ask_stream(
    backend: &crate::llm::Backend,
    doc: Option<&Doc>,
    question: &str,
    quote: Option<&str>,
    annotations: &[String],
    history: &[Turn],
    lang: Lang,
    on_delta: impl FnMut(&str),
) -> Result<String, String> {
    let question = question.trim();
    if question.is_empty() {
        return Err("Type a question".into());
    }
    let input = build_input(doc, question, quote, annotations, history);
    let reply = backend.stream(
        &ask_prompt(lang),
        &input.to_string(),
        &AtomicBool::new(false),
        on_delta,
    )?;
    let reply = reply.trim();
    if reply.is_empty() {
        return Err("No answer came back. Try asking again".into());
    }
    Ok(reply.to_string())
}

/// Writes an explainer post about `doc` in `lang`, calling `on_delta` with each piece as it is
/// written.
pub fn summarize_stream(
    backend: &crate::llm::Backend,
    doc: &Doc,
    annotations: &[String],
    lang: Lang,
    on_delta: impl FnMut(&str),
) -> Result<String, String> {
    let input = summary_input(doc, annotations);
    let reply = backend.stream(
        &summary_prompt(lang),
        &input.to_string(),
        &AtomicBool::new(false),
        on_delta,
    )?;
    let reply = reply.trim();
    if reply.is_empty() {
        return Err("No summary came back. Try again".into());
    }
    Ok(reply.to_string())
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComparePaperInput {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub year: String,
    #[serde(default)]
    pub authors: Vec<String>,
    #[serde(default)]
    pub venue: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub highlights: Vec<String>,
}

/// Streams a structured comparative AI survey across 2–6 selected library papers.
pub fn compare_papers_stream(
    backend: &crate::llm::Backend,
    papers: &[ComparePaperInput],
    question: &str,
    history: &[Turn],
    lang: Lang,
    on_delta: impl FnMut(&str),
) -> Result<String, String> {
    if papers.len() < 2 {
        return Err("Select at least 2 papers to compare".into());
    }
    let question = question.trim();
    if question.is_empty() {
        return Err("Type a comparison question".into());
    }
    let per_paper_budget = (54_000 / papers.len()).clamp(4_500, 18_000);
    let compact_papers: Vec<serde_json::Value> = papers
        .iter()
        .map(|p| {
            serde_json::json!({
                "id": p.id,
                "title": p.title,
                "year": p.year,
                "authors": p.authors.iter().take(4).cloned().collect::<Vec<_>>(),
                "venue": p.venue,
                "excerpt": clip(&p.text, per_paper_budget),
                "annotations": p.highlights.iter().take(12).map(|h| clip(h, 400)).collect::<Vec<_>>(),
            })
        })
        .collect();
    let system = crate::prompts::effective(crate::prompts::PromptId::Compare, lang);
    let input = serde_json::json!({
        "papers": compact_papers,
        "history": recent(history),
        "question": question,
    });
    let reply = backend.stream(
        &system,
        &input.to_string(),
        &AtomicBool::new(false),
        on_delta,
    )?;
    let reply = reply.trim();
    if reply.is_empty() {
        return Err("No comparison answer came back. Try again".into());
    }
    Ok(reply.to_string())
}

/// Builds a concise plain-text digest of a downloaded `Doc` for multi-paper comparison.
pub fn doc_digest(doc: &Doc) -> String {
    paper_text(doc)
}

fn summary_input(doc: &Doc, annotations: &[String]) -> serde_json::Value {
    let compact_ann: Vec<String> = annotations
        .iter()
        .filter(|s| !s.trim().is_empty())
        .take(20)
        .map(|s| clip(s.trim(), 400))
        .collect();
    if compact_ann.is_empty() {
        serde_json::json!({
            "paper": Paper { title: &doc.title, text: fit(&paper_text(doc), None, PAPER_CHARS) }
        })
    } else {
        serde_json::json!({
            "paper": Paper { title: &doc.title, text: fit(&paper_text(doc), None, PAPER_CHARS) },
            "annotations": compact_ann,
        })
    }
}

fn build_input(
    doc: Option<&Doc>,
    question: &str,
    quote: Option<&str>,
    annotations: &[String],
    history: &[Turn],
) -> serde_json::Value {
    let quote = quote.map(str::trim).filter(|q| !q.is_empty());
    let compact_ann: Vec<String> = annotations
        .iter()
        .filter(|s| !s.trim().is_empty())
        .take(20)
        .map(|s| clip(s.trim(), 400))
        .collect();
    let input = Input {
        paper: doc.map(|d| Paper {
            title: &d.title,
            text: fit(&paper_text(d), quote, PAPER_CHARS),
        }),
        selection: quote.map(|q| clip(q, QUOTE_CHARS)),
        annotations: compact_ann,
        history: recent(history),
        question,
    };
    serde_json::to_value(input).expect("ask input is JSON")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Builder;

    fn sample() -> Doc {
        let mut b = Builder::default();
        b.title = "Paper".into();
        b.heading(1, "Introduction");
        let m = b.math("x^2");
        b.para(&format!("We square {m} here. Then we stop."));
        b.blocks.push(Block::Equation {
            tex: vec!["a=b".into(), "c=d".into()],
        });
        b.blocks.push(Block::Figure {
            images: vec![],
            caption: None,
        });
        b.fixed("[1] A reference.", false);
        b.finish("x".into(), "arxiv")
    }

    #[test]
    fn flattens_blocks_and_restores_math() {
        assert_eq!(
            paper_text(&sample()),
            "Introduction\n\nWe square $x^2$ here. Then we stop.\n\n$$a=b \\\\ c=d$$\n\n[1] A reference."
        );
    }

    #[test]
    fn unknown_placeholders_stay() {
        assert_eq!(
            restore_math("a ⟦M3⟧ b ⟦Mx⟧ ⟦M0⟧", &["y".into()]),
            "a ⟦M3⟧ b ⟦Mx⟧ $y$"
        );
    }

    #[test]
    fn long_text_is_truncated_at_char_boundary() {
        let text = "가".repeat(50);
        assert_eq!(fit(&text, None, 10), format!("{}\n…", "가".repeat(10)));
        assert_eq!(fit("short", None, 10), "short");
    }

    #[test]
    fn window_follows_selection_past_cap() {
        let text = format!("{}TARGET{}", "a".repeat(100), "b".repeat(100));
        let got = fit(&text, Some(" TARGET "), 20);
        assert!(got.starts_with("…\n") && got.ends_with("\n…"));
        assert!(got.contains("aaaaaaaTARGETbbbbbbb"));
        assert_eq!(got.chars().count(), 20 + 4);
        // A selection inside the cap keeps the start.
        let got = fit(&text, Some("aaa"), 20);
        assert!(got.starts_with("aaaa") && got.ends_with("\n…"));
        // Near the end the window stays full length.
        let text = format!("{}END", "a".repeat(100));
        let got = fit(&text, Some("END"), 20);
        assert!(got.ends_with("aEND"));
        assert_eq!(got.chars().count(), 20 + 2);
    }

    #[test]
    fn input_json_shape() {
        let doc = sample();
        let history: Vec<Turn> = (0..12)
            .map(|i| Turn {
                role: "user".into(),
                text: format!("q{i}"),
            })
            .collect();
        let v = build_input(Some(&doc), "뭐예요?", Some("  square  "), &[], &history);
        assert_eq!(v["paper"]["title"], "Paper");
        assert!(v["paper"]["text"].as_str().unwrap().contains("$x^2$"));
        assert_eq!(v["selection"], "square");
        assert_eq!(v["question"], "뭐예요?");
        assert_eq!(v["history"].as_array().unwrap().len(), HISTORY_TURNS);
        assert_eq!(v["history"][0]["text"], "q4");
        let v = build_input(None, "q", Some(" "), &[], &[]);
        assert!(v["paper"].is_null() && v["selection"].is_null());
    }

    #[test]
    fn summary_input_has_only_the_paper() {
        let v = summary_input(&sample(), &[]);
        assert_eq!(v["paper"]["title"], "Paper");
        assert!(v["paper"]["text"].as_str().unwrap().contains("$x^2$"));
        assert_eq!(v.as_object().unwrap().len(), 1);
    }

    #[test]
    fn empty_question_is_rejected() {
        assert_eq!(
            ask(
                &crate::llm::Backend::Openai {
                    base: "https://unused.invalid".into(),
                    key: None,
                    model: "unused".into(),
                    effort: String::new(),
                },
                None,
                "  ",
                None,
                &[],
                Lang::Ko
            )
            .unwrap_err(),
            "Type a question"
        );
    }

    #[test]
    fn gloss_takes_only_short_selections() {
        let unused = crate::llm::Backend::Openai {
            base: "https://unused.invalid".into(),
            key: None,
            model: "unused".into(),
            effort: String::new(),
        };
        let long = "word ".repeat(GLOSS_MAX);
        for text in ["   ", long.as_str()] {
            assert_eq!(
                gloss(&unused, text, "", Lang::Ko).unwrap_err(),
                "Select a word or a short passage to translate"
            );
        }
        let gp = crate::prompts::PromptId::Gloss.default_markdown(Lang::Ja);
        assert!(gp.contains("Japanese") && !gp.contains("{LANG}"));
    }

    #[test]
    fn prompts_follow_the_language() {
        assert_eq!(
            ask_prompt(Lang::Ko),
            crate::prompts::PromptId::Ask.default_markdown(Lang::Ko)
        );
        assert_eq!(
            summary_prompt(Lang::Ko),
            crate::prompts::PromptId::Summary.default_markdown(Lang::Ko)
        );
        assert!(summary_prompt(Lang::Ko).contains("결론부터 말하면"));
        for lang in Lang::ALL.into_iter().filter(|l| *l != Lang::Ko) {
            let (a, s) = (ask_prompt(lang), summary_prompt(lang));
            assert!(a.contains(&format!("Answer in {}", lang.name())));
            assert!(s.contains(&format!("Write in natural {}", lang.name())));
            assert!(!a.contains("{LANG}") && !s.contains("{LANG}") && !s.contains("{LENGTH}"));
        }
    }
}

// ---- Library Q&A (opt-in): answers from passages retrieved across the whole library ---------

/// Most passages and characters sent per library question, to keep each call small.
pub const LIBRARY_EXCERPTS: usize = 10;
pub const LIBRARY_CHARS: usize = 9_000;
const LIBRARY_EXCERPT_CHARS: usize = 1_100;

const LIBRARY_RULES: &str = "LIBRARY MODE: You are answering across the user's own paper library, not one paper. \
The input's `excerpts` are numbered passages retrieved from different papers (each with its paper title). \
Answer only from these excerpts. Cite every claim with the excerpt number in square brackets, like [2] or [1][4], \
and name the paper when comparing papers. If the excerpts don't cover the question, say so in one sentence and \
suggest which of the listed papers is closest. Ignore the usual single-paper `paper` field; there is none.";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LibraryExcerpt {
    pub n: usize,
    pub doc_id: String,
    pub title: String,
    pub unit_id: Option<u32>,
    pub sentence_index: Option<usize>,
    pub text: String,
}

#[derive(Serialize)]
struct LibraryInput<'a> {
    excerpts: Vec<serde_json::Value>,
    history: Vec<Turn>,
    question: &'a str,
}

/// The paragraph that holds `unit_id` in `doc`, with math restored.
pub fn unit_paragraph(doc: &Doc, unit_id: u32) -> Option<String> {
    doc.blocks.iter().find_map(|b| match b {
        Block::Heading { unit, .. } | Block::Para { unit } if unit.id == unit_id => Some(unit_text(unit, &doc.math)),
        Block::Figure { caption: Some(c), .. } | Block::Table { caption: Some(c), .. } if c.id == unit_id => {
            Some(unit_text(c, &doc.math))
        }
        _ => None,
    })
}

/// Clips `text` to `n` chars on a char boundary.
pub fn clip_chars(text: &str, n: usize) -> String {
    clip(text, n)
}

/// Answers `question` from `excerpts` of the library in `lang`, streaming the answer.
pub fn ask_library_stream(
    backend: &crate::llm::Backend,
    excerpts: &[LibraryExcerpt],
    question: &str,
    history: &[Turn],
    lang: Lang,
    on_delta: impl FnMut(&str),
) -> Result<String, String> {
    let question = question.trim();
    if question.is_empty() {
        return Err("Type a question".into());
    }
    if excerpts.is_empty() {
        return Err("Nothing in your library matches this question".into());
    }
    let input = LibraryInput {
        excerpts: excerpts
            .iter()
            .map(|e| serde_json::json!({ "n": e.n, "paper": e.title, "text": clip(&e.text, LIBRARY_EXCERPT_CHARS) }))
            .collect(),
        history: recent(history),
        question,
    };
    let system = format!("{}\n\n{}", ask_prompt(lang), LIBRARY_RULES);
    let input = serde_json::to_value(input).expect("library input is JSON");
    let reply = backend.stream(&system, &input.to_string(), &AtomicBool::new(false), on_delta)?;
    let reply = reply.trim();
    if reply.is_empty() {
        return Err("No answer came back. Try asking again".into());
    }
    Ok(reply.to_string())
}
