//! Questions about the open paper, answered by Claude with the paper text as context.

use crate::lang::Lang;
use crate::model::{Block, Doc, Unit};
use crate::recommend::Turn;
use crate::translate;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const HISTORY_TURNS: usize = 8;
const TURN_CHARS: usize = 1500;
const PAPER_CHARS: usize = 60_000;
const QUOTE_CHARS: usize = 4000;

/// Answers being written that the reader can stop, by the id the window gave them.
static RUNNING: Mutex<Option<HashMap<String, Arc<AtomicBool>>>> = Mutex::new(None);

/// One answer being written. It can be stopped by its id until this is dropped.
pub struct Running {
    id: Option<String>,
    cancel: Arc<AtomicBool>,
}

impl Running {
    pub fn start(id: Option<String>) -> Self {
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some(id) = &id {
            let mut running = RUNNING.lock().unwrap();
            running.get_or_insert_default().insert(id.clone(), cancel.clone());
        }
        Self { id, cancel }
    }

    pub fn cancel(&self) -> &AtomicBool {
        &self.cancel
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        if let (Some(id), Some(running)) = (&self.id, RUNNING.lock().unwrap().as_mut()) {
            running.remove(id);
        }
    }
}

/// Stops the answer `id` if it is still being written.
pub fn stop(id: &str) {
    if let Some(cancel) = RUNNING.lock().unwrap().as_ref().and_then(|r| r.get(id)) {
        cancel.store(true, Ordering::Relaxed);
    }
}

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

/// An answer boiled down to a note to keep with the paper.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct AnswerNote {
    pub title: String,
    pub note: String,
}

/// Boils an answer down to a short note in `lang`. `before` is the exchange before the question,
/// for a question that only makes sense after it.
pub fn note(
    backend: &crate::llm::Backend,
    passage: &str,
    before: &str,
    question: &str,
    answer: &str,
    lang: Lang,
) -> Result<AnswerNote, String> {
    if answer.trim().is_empty() {
        return Err("There is no answer to keep".into());
    }
    let input = serde_json::json!({
        "passage": clip(passage.trim(), QUOTE_CHARS),
        "before": clip(before.trim(), TURN_CHARS),
        "question": clip(question.trim(), TURN_CHARS),
        "answer": clip(answer.trim(), 12_000),
    });
    let prompt = translate::fill(include_str!("../prompts/template/note.md"), lang);
    let reply = backend.complete(&prompt, &input.to_string(), &AtomicBool::new(false))?;
    read_note(&reply).ok_or_else(|| "No note came back. Try again".to_string())
}

fn read_note(reply: &str) -> Option<AnswerNote> {
    let n: AnswerNote = serde_json::from_str(translate::extract_json(reply)?).ok()?;
    let title = n.title.split_whitespace().collect::<Vec<_>>().join(" ");
    let title = title.trim_start_matches('#').trim().to_string();
    let note = n.note.trim().to_string();
    (!note.is_empty()).then_some(AnswerNote { title, note })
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
pub(crate) fn restore_math(text: &str, math: &[String]) -> String {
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
            Block::Equation { tex, .. } => format!("$${}$$", tex.join(" \\\\ ")),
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
    ask_stream(backend, doc, question, quote, &[], &[], history, lang, &AtomicBool::new(false), |_| {})
}

/// [`ask`], calling `on_delta` with each piece of the answer as Claude writes it.
/// Shown above an answer when the model couldn't take the figure image.
fn no_image_note(lang: Lang) -> &'static str {
    match lang {
        Lang::Ko => "_이 모델은 이미지를 볼 수 없어서 캡션과 본문만으로 설명해요._\n\n",
        Lang::Ja => "_このモデルは画像を読めないため、キャプションと本文だけで説明します。_\n\n",
        Lang::Zh => "_此模型无法查看图片，因此仅根据图注和正文进行解释。_\n\n",
        Lang::Es => "_Este modelo no puede ver imágenes, así que lo explico solo con el pie y el texto._\n\n",
        Lang::Fr => "_Ce modèle ne peut pas voir les images : l’explication s’appuie sur la légende et le texte._\n\n",
        Lang::De => "_Dieses Modell kann keine Bilder sehen, daher erkläre ich es nur anhand der Bildunterschrift und des Texts._\n\n",
        Lang::Pt => "_Este modelo não consegue ver imagens, então explico só com a legenda e o texto._\n\n",
    }
}

pub fn ask_stream(
    backend: &crate::llm::Backend,
    doc: Option<&Doc>,
    question: &str,
    quote: Option<&str>,
    annotations: &[String],
    images: &[crate::llm::ImageInput],
    history: &[Turn],
    lang: Lang,
    cancel: &AtomicBool,
    mut on_delta: impl FnMut(&str),
) -> Result<String, String> {
    let question = question.trim();
    if question.is_empty() {
        return Err("Type a question".into());
    }
    let input = build_input(doc, question, quote, annotations, history).to_string();
    let system = ask_prompt(lang);
    let reply = if images.is_empty() {
        backend.stream(&system, &input, cancel, on_delta)?
    } else {
        let mut sent = false;
        match backend.stream_with_images(&system, &input, images, cancel, |d| {
            sent = true;
            on_delta(d)
        }) {
            Ok(r) => r,
            // The model can't look at images: answer from the caption and the paper, and say so.
            Err(e) if !sent && !cancel.load(Ordering::Relaxed) => {
                let note = no_image_note(lang);
                on_delta(note);
                let text = backend.stream(&system, &input, cancel, &mut on_delta).map_err(|_| e)?;
                format!("{note}{text}")
            }
            Err(e) => return Err(e),
        }
    };
    let reply = reply.trim();
    if reply.is_empty() {
        return Err("No answer came back. Try asking again".into());
    }
    Ok(reply.to_string())
}

const EQUATION_PROMPT: &str = "You transcribe equations. The picture shows one displayed equation from a research paper. \
Write it as LaTeX that compiles with amsmath and KaTeX, exactly as printed: do not simplify, correct or explain anything. \
Use aligned for several lines. Leave out the equation number at the margin. \
The input holds the characters a PDF reader found there; their order is unreliable, so trust the picture. \
Reply with the LaTeX alone, without $$, \\[ \\] or a code fence.";

/// Reads an equation the PDF gave only as a picture. `rough` is the text found at its place.
pub fn read_equation(
    backend: &crate::llm::Backend,
    picture: &crate::llm::ImageInput,
    rough: &str,
    cancel: &AtomicBool,
) -> Result<String, String> {
    let input = serde_json::json!({ "extractedText": rough }).to_string();
    let reply = backend.stream_with_images(EQUATION_PROMPT, &input, std::slice::from_ref(picture), cancel, |_| {})?;
    clean_equation(&reply).ok_or_else(|| "Couldn't read this equation. Try again or copy it as an image".to_string())
}

/// The LaTeX in a model's reply, without the wrapping some models add. `None` when it can't be an
/// equation.
fn clean_equation(reply: &str) -> Option<String> {
    let mut s = reply.trim();
    if let Some(at) = s.find("```") {
        let inner = &s[at + 3..];
        let inner = inner.split_once('\n').map_or(inner, |(_, rest)| rest);
        s = inner.split("```").next().unwrap_or(inner).trim();
    }
    for (open, close) in [("$$", "$$"), ("\\[", "\\]"), ("\\(", "\\)"), ("$", "$")] {
        if let Some(x) = s.strip_prefix(open).and_then(|x| x.strip_suffix(close)) {
            s = x.trim();
        }
    }
    let mut depth = 0i32;
    let mut escaped = false;
    for c in s.chars() {
        match c {
            _ if escaped => escaped = false,
            '\\' => escaped = true,
            '{' => depth += 1,
            '}' => depth -= 1,
            _ => {}
        }
        if depth < 0 {
            return None;
        }
    }
    (depth == 0 && !s.is_empty() && s.len() < 8000 && !s.contains("$$")).then(|| s.to_string())
}

/// Writes an explainer post about `doc` in `lang`, calling `on_delta` with each piece as it is
/// written.
pub fn summarize_stream(
    backend: &crate::llm::Backend,
    doc: &Doc,
    annotations: &[String],
    lang: Lang,
    cancel: &AtomicBool,
    on_delta: impl FnMut(&str),
) -> Result<String, String> {
    let input = summary_input(doc, annotations);
    let reply = backend.stream(
        &summary_prompt(lang),
        &input.to_string(),
        cancel,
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
    cancel: &AtomicBool,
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
        cancel,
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
            image: None,
            read: false,
        });
        b.blocks.push(Block::Figure {
            images: vec![],
            caption: None,
        });
        b.fixed("[1] A reference.", false);
        b.finish("x".into(), "arxiv")
    }

    #[test]
    fn equation_replies_are_unwrapped() {
        let want = Some(r"\frac{a}{b} = \left\{ x \right.".to_string());
        for r in [
            r"\frac{a}{b} = \left\{ x \right.",
            "```latex\n\\frac{a}{b} = \\left\\{ x \\right.\n```",
            "Here it is:\n```\n$$\\frac{a}{b} = \\left\\{ x \\right.$$\n```",
            r"\[ \frac{a}{b} = \left\{ x \right. \]",
        ] {
            assert_eq!(clean_equation(r), want, "{r}");
        }
        assert_eq!(clean_equation(r"\frac{a}{b"), None);
        assert_eq!(clean_equation("  "), None);
    }

    #[test]
    fn an_answer_can_be_stopped_until_it_is_finished() {
        let a = Running::start(Some("test-stop-a".into()));
        let b = Running::start(Some("test-stop-b".into()));
        stop("test-stop-a");
        assert!(a.cancel().load(Ordering::Relaxed));
        assert!(!b.cancel().load(Ordering::Relaxed));
        drop(b);
        assert!(!RUNNING.lock().unwrap().as_ref().unwrap().contains_key("test-stop-b"));
        stop("test-stop-b");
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
    fn a_note_is_read_from_the_reply() {
        let n = read_note("Here:\n{\"title\": \"# TOLD\\n모델\", \"note\": \" TOLD는 잠재 공간에서 예측한다.\\n- 재구성 손실이 없다 \"}").unwrap();
        assert_eq!((n.title.as_str(), n.note.as_str()), ("TOLD 모델", "TOLD는 잠재 공간에서 예측한다.\n- 재구성 손실이 없다"));
        assert!(read_note(r#"{"title": "x", "note": " "}"#).is_none());
        assert!(read_note("no json").is_none());
        let prompt = translate::fill(include_str!("../prompts/template/note.md"), Lang::Ko);
        assert!(prompt.contains("Korean") && !prompt.contains("{LANG}"));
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
    cancel: &AtomicBool,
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
    let reply = backend.stream(&system, &input.to_string(), cancel, on_delta)?;
    let reply = reply.trim();
    if reply.is_empty() {
        return Err("No answer came back. Try asking again".into());
    }
    Ok(reply.to_string())

}
