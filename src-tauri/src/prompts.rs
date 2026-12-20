//! Per-language user-editable Agent Harness Markdown files (`<app_data>/prompts/<lang>/<id>.md`).
//!
//! All 14 built-in prompt files live under `src-tauri/prompts/` (`ko/*.md` and `template/*.md`)
//! as the single source of truth — embedded at compile time with `include_str!` and lazily
//! materialized per language under `<app_data>/prompts/<lang>/`.
//!
//! Users inspect the exact raw prompt Markdown in Settings and ask their connected AI agent to
//! revise it — either from Settings or directly via contextual feedback buttons inside
//! Translation, Roadmap, and AI Survey. Every AI module calls `prompts::effective(id, lang)`
//! directly, with zero duplicated hardcoded prompt strings.

use crate::lang::Lang;
use crate::llm::Backend;
use crate::translate;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, OnceLock};

const MAX_MARKDOWN_CHARS: usize = 24_000;

// ---- Embedded Single-Source Prompt Markdowns (14 files) ---------------------------------------

const KO_TRANSLATION_MD: &str = include_str!("../prompts/ko/translation.md");
const KO_TRANSLATION_EASY_MD: &str = include_str!("../prompts/ko/translation_easy.md");
const KO_SURVEY_PLAN_MD: &str = include_str!("../prompts/ko/survey_plan.md");
const KO_SURVEY_PICK_MD: &str = include_str!("../prompts/ko/survey_pick.md");
const KO_ASK_MD: &str = include_str!("../prompts/ko/ask.md");
const KO_SUMMARY_MD: &str = include_str!("../prompts/ko/summary.md");
const KO_COMPARE_MD: &str = include_str!("../prompts/ko/compare.md");
const KO_MATRIX_EXTRACT_MD: &str = include_str!("../prompts/ko/matrix_extract.md");
const KO_SYNTHESIS_MD: &str = include_str!("../prompts/ko/synthesis.md");
const KO_ARTIFACT_MD: &str = include_str!("../prompts/ko/artifact.md");
const KO_EXPERIMENT_PLAN_MD: &str = include_str!("../prompts/ko/experiment_plan.md");

const TPL_TRANSLATION_MD: &str = include_str!("../prompts/template/translation.md");
const TPL_TRANSLATION_EASY_MD: &str = include_str!("../prompts/template/translation_easy.md");
const TPL_ROADMAP_MD: &str = include_str!("../prompts/template/roadmap.md");
const TPL_SURVEY_PLAN_MD: &str = include_str!("../prompts/template/survey_plan.md");
const TPL_SURVEY_PICK_MD: &str = include_str!("../prompts/template/survey_pick.md");
const TPL_ASK_MD: &str = include_str!("../prompts/template/ask.md");
const TPL_SUMMARY_MD: &str = include_str!("../prompts/template/summary.md");
const TPL_GLOSS_MD: &str = include_str!("../prompts/template/gloss.md");
const TPL_COMPARE_MD: &str = include_str!("../prompts/template/compare.md");
const TPL_MATRIX_EXTRACT_MD: &str = include_str!("../prompts/template/matrix_extract.md");
const TPL_SYNTHESIS_MD: &str = include_str!("../prompts/template/synthesis.md");
const TPL_ARTIFACT_MD: &str = include_str!("../prompts/template/artifact.md");
const TPL_EXPERIMENT_PLAN_MD: &str = include_str!("../prompts/template/experiment_plan.md");

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PromptId {
    Translation,
    TranslationEasy,
    Roadmap,
    SurveyPlan,
    SurveyPick,
    Ask,
    Summary,
    Gloss,
    Compare,
    MatrixExtract,
    Synthesis,
    Artifact,
    ExperimentPlan,
}

impl PromptId {
    pub const ALL: [PromptId; 13] = [
        PromptId::Translation,
        PromptId::TranslationEasy,
        PromptId::Roadmap,
        PromptId::SurveyPlan,
        PromptId::SurveyPick,
        PromptId::Ask,
        PromptId::Summary,
        PromptId::Gloss,
        PromptId::Compare,
        PromptId::MatrixExtract,
        PromptId::Synthesis,
        PromptId::Artifact,
        PromptId::ExperimentPlan,
    ];

    pub fn filename(self) -> &'static str {
        match self {
            PromptId::Translation => "translation.md",
            PromptId::TranslationEasy => "translation_easy.md",
            PromptId::Roadmap => "roadmap.md",
            PromptId::SurveyPlan => "survey_plan.md",
            PromptId::SurveyPick => "survey_pick.md",
            PromptId::Ask => "ask.md",
            PromptId::Summary => "summary.md",
            PromptId::Gloss => "gloss.md",
            PromptId::Compare => "compare.md",
            PromptId::MatrixExtract => "matrix_extract.md",
            PromptId::Synthesis => "synthesis.md",
            PromptId::Artifact => "artifact.md",
            PromptId::ExperimentPlan => "experiment_plan.md",
        }
    }

    /// Returns the exact built-in prompt Markdown for `(self, lang)` rendered for `lang`.
    pub fn default_markdown(self, lang: Lang) -> String {
        let raw = match (lang, self) {
            (Lang::Ko, PromptId::Translation) => KO_TRANSLATION_MD.to_string(),
            (Lang::Ko, PromptId::TranslationEasy) => KO_TRANSLATION_EASY_MD.to_string(),
            (Lang::Ko, PromptId::SurveyPlan) => KO_SURVEY_PLAN_MD.to_string(),
            (Lang::Ko, PromptId::SurveyPick) => KO_SURVEY_PICK_MD.to_string(),
            (Lang::Ko, PromptId::Ask) => KO_ASK_MD.to_string(),
            (Lang::Ko, PromptId::Summary) => KO_SUMMARY_MD.to_string(),
            (Lang::Ko, PromptId::Compare) => KO_COMPARE_MD.to_string(),
            (Lang::Ko, PromptId::MatrixExtract) => KO_MATRIX_EXTRACT_MD.to_string(),
            (Lang::Ko, PromptId::Synthesis) => KO_SYNTHESIS_MD.to_string(),
            (Lang::Ko, PromptId::Artifact) => KO_ARTIFACT_MD.to_string(),
            (Lang::Ko, PromptId::ExperimentPlan) => KO_EXPERIMENT_PLAN_MD.to_string(),
            (_, PromptId::Translation) => translate::fill(TPL_TRANSLATION_MD, lang),
            (_, PromptId::TranslationEasy) => translate::fill(TPL_TRANSLATION_EASY_MD, lang),
            (_, PromptId::Roadmap) => translate::fill(TPL_ROADMAP_MD, lang),
            (_, PromptId::SurveyPlan) => translate::fill(TPL_SURVEY_PLAN_MD, lang),
            (_, PromptId::SurveyPick) => translate::fill(TPL_SURVEY_PICK_MD, lang),
            (_, PromptId::Ask) => translate::fill(TPL_ASK_MD, lang),
            (_, PromptId::Summary) => {
                let length = match lang {
                    Lang::Ja => "1200 to 2400 Japanese characters",
                    Lang::Zh => "800 to 1600 Chinese characters",
                    _ => "350 to 700 words",
                };
                translate::fill(TPL_SUMMARY_MD, lang).replace("{LENGTH}", length)
            }
            (_, PromptId::Gloss) => translate::fill(TPL_GLOSS_MD, lang),
            (_, PromptId::Compare) => translate::fill(TPL_COMPARE_MD, lang),
            (_, PromptId::MatrixExtract) => translate::fill(TPL_MATRIX_EXTRACT_MD, lang),
            (_, PromptId::Synthesis) => translate::fill(TPL_SYNTHESIS_MD, lang),
            (_, PromptId::Artifact) => translate::fill(TPL_ARTIFACT_MD, lang),
            (_, PromptId::ExperimentPlan) => translate::fill(TPL_EXPERIMENT_PLAN_MD, lang),
        };
        normalize_md(&raw)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptDoc {
    pub id: PromptId,
    pub lang: Lang,
    pub filename: String,
    pub content: String,
    pub is_custom: bool,
    pub can_undo: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptRevision {
    pub doc: PromptDoc,
    pub summary: String,
}

struct PromptStore {
    root: PathBuf,
    cache: HashMap<(Lang, PromptId), String>,
    previous: HashMap<(Lang, PromptId), String>,
}

/// Stable FNV-1a fingerprint so built-in prompt upgrades automatically refresh unmodified user files
/// without ever overwriting prompt files the user customized.
fn fingerprint(s: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in normalize_md(s).as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

impl PromptStore {
    fn path(&self, lang: Lang, id: PromptId) -> PathBuf {
        self.root.join(lang.code()).join(id.filename())
    }

    fn meta_path(&self) -> PathBuf {
        self.root.join(".builtin_hashes.json")
    }

    fn load_hashes(&self) -> HashMap<String, String> {
        std::fs::read_to_string(self.meta_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn save_hashes(&self, map: &HashMap<String, String>) {
        if let Ok(bytes) = serde_json::to_vec_pretty(map) {
            let _ = write_atomic(&self.meta_path(), &bytes);
        }
    }

    fn ensure_loaded(&mut self, lang: Lang, id: PromptId) -> String {
        if let Some(s) = self.cache.get(&(lang, id)) {
            return s.clone();
        }
        let path = self.path(lang, id);
        let def = id.default_markdown(lang);
        let def_fp = fingerprint(&def);
        let key = format!("{}/{}", lang.code(), id.filename());
        let mut hashes = self.load_hashes();
        let last_builtin_fp = hashes.get(&key).cloned();

        let content = match std::fs::read_to_string(&path) {
            Ok(s) if !s.trim().is_empty() => {
                let norm = normalize_md(&s);
                let disk_fp = fingerprint(&norm);
                // Auto-upgrade unmodified built-in prompts when the app ships an improved harness.
                // Also auto-upgrade legacy pre-hash `artifact.md` / `experiment_plan.md` files that
                // still carry the initial built-in headers without user edits.
                let is_legacy_unmodified = last_builtin_fp.is_none()
                    && matches!(id, PromptId::Artifact | PromptId::ExperimentPlan)
                    && (norm.contains("You are an AI research visualization designer embedded inside Readdikulus")
                        || norm.contains("You are an expert interactive technical essay designer")
                        || norm.contains("Beginner-Friendly 0 → 1 Reproduction Playbook")
                        || norm.contains("초보자용 0 → 1 단계별 재현 플랜"));
                if disk_fp != def_fp && (last_builtin_fp.as_deref() == Some(disk_fp.as_str()) || is_legacy_unmodified) {
                    let _ = write_atomic(&path, def.as_bytes());
                    hashes.insert(key, def_fp);
                    self.save_hashes(&hashes);
                    def
                } else {
                    if last_builtin_fp.is_none() && disk_fp == def_fp {
                        hashes.insert(key, def_fp);
                        self.save_hashes(&hashes);
                    }
                    norm
                }
            }
            _ => {
                let _ = write_atomic(&path, def.as_bytes());
                hashes.insert(key, def_fp);
                self.save_hashes(&hashes);
                def
            }
        };
        self.cache.insert((lang, id), content.clone());
        content
    }

    fn build_doc(&mut self, lang: Lang, id: PromptId) -> PromptDoc {
        let content = self.ensure_loaded(lang, id);
        let def = id.default_markdown(lang);
        PromptDoc {
            id,
            lang,
            filename: format!("{}/{}", lang.code(), id.filename()),
            is_custom: normalize_md(&content) != def,
            content,
            can_undo: self.previous.contains_key(&(lang, id)),
        }
    }
}

static STORE: OnceLock<Mutex<PromptStore>> = OnceLock::new();

/// Initializes `<app_data>/prompts/` for per-language Markdown storage (`prompts/<lang>/*.md`)
/// and removes any obsolete flat `.md` files left by an earlier dev build.
pub fn init(app_data: &Path) {
    let root = app_data.join("prompts");
    let _ = std::fs::create_dir_all(&root);
    // Clean up obsolete flat files from earlier pre-language-split build if present.
    for stale in [
        "translation.md",
        "translation_easy.md",
        "roadmap.md",
        "survey.md",
        "assistant.md",
    ] {
        let p = root.join(stale);
        if p.is_file() {
            let _ = std::fs::remove_file(p);
        }
    }
    let _ = STORE.set(Mutex::new(PromptStore {
        root,
        cache: HashMap::new(),
        previous: HashMap::new(),
    }));
}

fn normalize_md(s: &str) -> String {
    s.replace("\r\n", "\n").trim().to_string()
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| "Couldn't create prompts folder".to_string())?;
    }
    let tmp = path.with_extension("md.tmp");
    std::fs::write(&tmp, bytes).map_err(|_| "Couldn't write prompt file".to_string())?;
    std::fs::rename(&tmp, path).map_err(|_| "Couldn't save prompt file".to_string())
}

/// Returns the active prompt Markdown for `(id, lang)`: loads from `<app_data>/prompts/<lang>/`
/// when initialized, or returns the built-in default directly in isolated unit tests.
pub fn effective(id: PromptId, lang: Lang) -> String {
    if let Some(lock) = STORE.get() {
        if let Ok(mut guard) = lock.lock() {
            return guard.ensure_loaded(lang, id);
        }
    }
    id.default_markdown(lang)
}

/// Ensures a customized prompt still mentions a required JSON output schema guard.
/// When untouched (or already containing `marker`), returns `prompt` unchanged.
pub fn with_json_guard(prompt: String, marker: &str, fallback_contract: &str) -> String {
    if prompt.contains(marker) {
        prompt
    } else {
        format!("{prompt}\n\n{fallback_contract}")
    }
}

/// Lists all 8 prompt documents for `lang` with their current raw Markdown and status flags.
pub fn list(lang: Lang) -> Vec<PromptDoc> {
    if let Some(lock) = STORE.get() {
        if let Ok(mut guard) = lock.lock() {
            return PromptId::ALL
                .iter()
                .map(|&id| guard.build_doc(lang, id))
                .collect();
        }
    }
    PromptId::ALL
        .iter()
        .map(|&id| PromptDoc {
            id,
            lang,
            filename: format!("{}/{}", lang.code(), id.filename()),
            content: id.default_markdown(lang),
            is_custom: false,
            can_undo: false,
        })
        .collect()
}

/// Saves a revised Markdown string to `<app_data>/prompts/<lang>/<id>.md` and keeps 1-step Undo.
pub fn save_content(id: PromptId, lang: Lang, content: String) -> Result<PromptDoc, String> {
    let clean = normalize_md(&content);
    if clean.is_empty() {
        return Err("Prompt markdown cannot be empty".into());
    }
    if clean.chars().count() > MAX_MARKDOWN_CHARS {
        return Err("Prompt markdown is too long".into());
    }
    let Some(lock) = STORE.get() else {
        return Err("Prompt store not initialized".into());
    };
    let mut guard = lock
        .lock()
        .map_err(|_| "Prompt store lock failed".to_string())?;
    let prev = guard.ensure_loaded(lang, id);
    let path = guard.path(lang, id);
    write_atomic(&path, clean.as_bytes())?;
    if normalize_md(&prev) != clean {
        guard.previous.insert((lang, id), prev);
    }
    guard.cache.insert((lang, id), clean);
    Ok(guard.build_doc(lang, id))
}

/// Reverts the last revision of `(id, lang)` in memory and on disk.
pub fn undo(id: PromptId, lang: Lang) -> Result<PromptDoc, String> {
    let Some(lock) = STORE.get() else {
        return Err("Prompt store not initialized".into());
    };
    let mut guard = lock
        .lock()
        .map_err(|_| "Prompt store lock failed".to_string())?;
    let Some(prev) = guard.previous.remove(&(lang, id)) else {
        return Ok(guard.build_doc(lang, id));
    };
    let path = guard.path(lang, id);
    write_atomic(&path, prev.as_bytes())?;
    guard.cache.insert((lang, id), prev);
    Ok(guard.build_doc(lang, id))
}

/// Restores `(id, lang)` back to its built-in default Markdown (saving 1-step Undo).
pub fn reset(id: PromptId, lang: Lang) -> Result<PromptDoc, String> {
    let Some(lock) = STORE.get() else {
        return Err("Prompt store not initialized".into());
    };
    let mut guard = lock
        .lock()
        .map_err(|_| "Prompt store lock failed".to_string())?;
    let prev = guard.ensure_loaded(lang, id);
    let def = id.default_markdown(lang);
    let path = guard.path(lang, id);
    write_atomic(&path, def.as_bytes())?;
    if normalize_md(&prev) != def {
        guard.previous.insert((lang, id), prev);
    }
    guard.cache.insert((lang, id), def);
    Ok(guard.build_doc(lang, id))
}

/// Restores all 8 prompt files for `lang` back to their built-in defaults (saving 1-step Undo).
pub fn reset_all(lang: Lang) -> Result<Vec<PromptDoc>, String> {
    let Some(lock) = STORE.get() else {
        return Err("Prompt store not initialized".into());
    };
    let mut guard = lock
        .lock()
        .map_err(|_| "Prompt store lock failed".to_string())?;
    for id in PromptId::ALL {
        let prev = guard.ensure_loaded(lang, id);
        let def = id.default_markdown(lang);
        let path = guard.path(lang, id);
        write_atomic(&path, def.as_bytes())?;
        if normalize_md(&prev) != def {
            guard.previous.insert((lang, id), prev);
        }
        guard.cache.insert((lang, id), def);
    }
    Ok(PromptId::ALL
        .iter()
        .map(|&id| guard.build_doc(lang, id))
        .collect())
}

#[derive(Deserialize)]
struct EditorReply {
    #[serde(default)]
    summary: String,
    #[serde(default)]
    content: String,
}

const EDITOR_SYSTEM_PROMPT: &str = r#"You edit an AI system-prompt Markdown file used directly by Readdikulus (an AI research paper reader).

Input on stdin is JSON:
{"file": string, "currentMarkdown": string, "feedback": string, "replyLanguage": string}

Reply with ONLY this JSON and nothing else:
{"summary": string, "content": string}

Rules:
- "content": the complete updated prompt Markdown incorporating the user's feedback cleanly.
- Preserve existing rules that do not conflict with the user's feedback; modify, add, or remove only what the user asked for.
- NEVER alter or remove any `Input on stdin is JSON:` lines, `Reply with ONLY this JSON` schema lines, or math placeholder rules like `⟦M12⟧` — the app parses structured outputs from those exact schemas.
- Do NOT wrap "content" inside extra triple backticks.
- "summary": one concise sentence in `replyLanguage` explaining exactly what was updated in the prompt file."#;

fn parse_editor_reply(raw: &str) -> Result<EditorReply, String> {
    let slice = translate::extract_json(raw)
        .ok_or_else(|| "The agent did not return a valid JSON update".to_string())?;
    let parsed: EditorReply = serde_json::from_str(slice)
        .map_err(|_| "Couldn't parse the agent's markdown update".to_string())?;
    let content = normalize_md(&parsed.content);
    if content.is_empty() {
        return Err("The agent returned empty markdown content".into());
    }
    Ok(EditorReply {
        summary: parsed.summary.trim().to_string(),
        content,
    })
}

/// Asks the user's connected LLM backend to revise `(id, lang)`'s prompt Markdown based on
/// `feedback`, persists the updated file to `<app_data>/prompts/<lang>/<filename>`, and returns
/// the new document plus a 1-sentence change summary.
pub fn revise_with_agent(
    id: PromptId,
    feedback: &str,
    lang: Lang,
    backend: &Backend,
) -> Result<PromptRevision, String> {
    let fb = feedback.trim();
    if fb.is_empty() {
        return Err("Please enter your feedback or edit request".into());
    }
    let current = effective(id, lang);
    let payload = serde_json::json!({
        "file": format!("{}/{}", lang.code(), id.filename()),
        "currentMarkdown": current,
        "feedback": fb,
        "replyLanguage": lang.name(),
    });
    let input = serde_json::to_string(&payload)
        .map_err(|_| "Couldn't encode prompt revision request".to_string())?;
    let cancel = AtomicBool::new(false);
    let raw = backend.complete(EDITOR_SYSTEM_PROMPT, &input, &cancel)?;
    let reply = parse_editor_reply(&raw)?;
    let doc = save_content(id, lang, reply.content)?;
    let summary = if reply.summary.is_empty() {
        format!("Updated {}", doc.filename)
    } else {
        reply.summary
    };
    Ok(PromptRevision { doc, summary })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_agent_editor_reply_and_strips_fences() {
        let raw = "```json\n{\"summary\":\"Changed tone to formal declarative.\",\"content\":\"# Custom Harness\\n\\n- Use declarative tone.\"}\n```";
        let parsed = parse_editor_reply(raw).unwrap();
        assert_eq!(parsed.summary, "Changed tone to formal declarative.");
        assert_eq!(parsed.content, "# Custom Harness\n\n- Use declarative tone.");
    }

    #[test]
    fn defaults_cover_all_prompt_ids_and_languages_cleanly() {
        for lang in Lang::ALL {
            for id in PromptId::ALL {
                let md = id.default_markdown(lang);
                assert!(!md.is_empty(), "empty default for {lang:?}/{id:?}");
                assert!(
                    !["{LANG}", "{REGISTER}", "{FIGURE}", "{TABLE}", "{LENGTH}"]
                        .iter()
                        .any(|ph| md.contains(ph)),
                    "unfilled placeholder in {lang:?}/{id:?}"
                );
            }
        }
    }
}
