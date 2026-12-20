//! Persistent Research Notes (analysis, peer review, cross-paper synthesis, experiment/idea logs)
//! with Claim ↔ Evidence backlinks (`[[paperId|anchor]]`) and LLM-powered research co-authoring
//! & verification using `prompts/<lang>/synthesis.md`.

use crate::lang::Lang;
use crate::llm::Backend;
use crate::prompts::{self, PromptId};
use crate::translate;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperResourceRef {
    pub kind: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperContext {
    pub paper_id: String,
    pub title: String,
    #[serde(default)]
    pub year: String,
    pub digest: String,
    #[serde(default)]
    pub resources: Vec<PaperResourceRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceSnippet {
    pub paper_id: String,
    pub title: String,
    #[serde(default)]
    pub year: String,
    #[serde(default)]
    pub anchor: String,
    pub quote: String,
    #[serde(default)]
    pub comment: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimCheck {
    pub claim: String,
    /// `"verified"` | `"needs_check"` | `"unsupported"`
    pub status: String,
    pub reason: String,
    #[serde(default)]
    pub paper_id: String,
    #[serde(default)]
    pub anchor: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesisNote {
    pub id: String,
    pub title: String,
    /// `"note"` | `"analysis"` | `"review"` | `"synthesis"` | `"idea"`
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub markdown: String,
    #[serde(default)]
    pub paper_ids: Vec<String>,
    #[serde(default)]
    pub checks: Vec<ClaimCheck>,
    pub updated_at: u64,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn safe_id(id: &str) -> String {
    let s: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if s.is_empty() {
        format!("syn-{}", now_secs())
    } else {
        s
    }
}

fn syn_dir(app_data: &Path) -> PathBuf {
    app_data.join("syntheses")
}

pub fn list(app_data: &Path) -> Vec<SynthesisNote> {
    let dir = syn_dir(app_data);
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<SynthesisNote> = entries
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("json"))
        .filter_map(|e| std::fs::read(e.path()).ok())
        .filter_map(|b| serde_json::from_slice::<SynthesisNote>(&b).ok())
        .collect();
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

pub fn save(app_data: &Path, mut note: SynthesisNote) -> Result<SynthesisNote, String> {
    note.id = safe_id(&note.id);
    note.updated_at = now_secs();
    let dir = syn_dir(app_data);
    std::fs::create_dir_all(&dir).map_err(|_| "Couldn't create syntheses folder".to_string())?;
    let path = dir.join(format!("{}.json", note.id));
    let bytes =
        serde_json::to_vec_pretty(&note).map_err(|_| "Couldn't serialize synthesis note".to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &bytes).map_err(|_| "Couldn't write synthesis note".to_string())?;
    std::fs::rename(&tmp, &path).map_err(|_| "Couldn't save synthesis note".to_string())?;
    Ok(note)
}

pub fn delete(app_data: &Path, id: &str) -> Result<(), String> {
    let path = syn_dir(app_data).join(format!("{}.json", safe_id(id)));
    if path.exists() {
        std::fs::remove_file(path).map_err(|_| "Couldn't delete synthesis note".to_string())?;
    }
    Ok(())
}

/// Runs a versatile AI research note task (single-paper analysis, peer review, cross-paper
/// synthesis, idea generation, or custom instruction on the current note) via `synthesis.md`.
pub fn draft_with_agent(
    backend: &Backend,
    topic: &str,
    kind: &str,
    instruction: &str,
    existing_note: &str,
    papers: &[PaperContext],
    snippets: &[EvidenceSnippet],
    lang: Lang,
) -> Result<String, String> {
    if papers.is_empty() && snippets.is_empty() && existing_note.trim().is_empty() && instruction.trim().is_empty() {
        return Err("Link at least one paper or write an instruction/note first".into());
    }
    let prompt_id = if kind.trim() == "experiment" {
        PromptId::ExperimentPlan
    } else {
        PromptId::Synthesis
    };
    let system = prompts::effective(prompt_id, lang);
    let payload = serde_json::json!({
        "task": "draft",
        "topic": topic.trim(),
        "kind": kind.trim(),
        "instruction": instruction.trim(),
        "existingNote": existing_note.trim(),
        "papers": papers,
        "snippets": snippets.iter().take(48).collect::<Vec<_>>(),
    });
    let input = serde_json::to_string(&payload)
        .map_err(|_| "Couldn't encode synthesis draft request".to_string())?;
    let reply = backend.complete(&system, &input, &AtomicBool::new(false))?;
    let clean = reply.trim().to_string();
    if clean.is_empty() {
        return Err("No synthesis draft came back. Try again".into());
    }
    Ok(clean)
}

#[derive(Deserialize)]
struct VerifyReply {
    #[serde(default)]
    checks: Vec<ClaimCheck>,
}

/// Cross-verifies claims in `note_markdown` strictly against `papers` and `snippets`.
pub fn verify_with_agent(
    backend: &Backend,
    note_markdown: &str,
    papers: &[PaperContext],
    snippets: &[EvidenceSnippet],
    lang: Lang,
) -> Result<Vec<ClaimCheck>, String> {
    if note_markdown.trim().is_empty() {
        return Err("Write a note before verifying claims".into());
    }
    let system = prompts::with_json_guard(
        prompts::effective(PromptId::Synthesis, lang),
        "\"checks\"",
        r#"Reply with ONLY this JSON: {"checks": [{"claim": string, "status": "verified" | "needs_check" | "unsupported", "reason": string, "paperId": string, "anchor": string}]}"#,
    );
    let payload = serde_json::json!({
        "task": "verify",
        "note": note_markdown,
        "papers": papers,
        "snippets": snippets.iter().take(48).collect::<Vec<_>>(),
    });
    let input = serde_json::to_string(&payload)
        .map_err(|_| "Couldn't encode verification request".to_string())?;
    let raw = backend.complete(&system, &input, &AtomicBool::new(false))?;
    let slice = translate::extract_json(&raw)
        .ok_or_else(|| "The agent did not return valid verification JSON".to_string())?;
    let parsed: VerifyReply = serde_json::from_str(slice)
        .map_err(|_| "Couldn't parse verification checks".to_string())?;
    Ok(parsed.checks)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthesis_notes_persist_and_delete() {
        let dir = std::env::temp_dir().join(format!("readdikulus-syn-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let note = SynthesisNote {
            id: "kv-cache".into(),
            title: "KV Cache Compression".into(),
            kind: "analysis".into(),
            tags: vec!["llm".into()],
            markdown: "## Key Methods\n- Uses INT4 [[arxiv-2401.00001|§3.1]]".into(),
            paper_ids: vec!["arxiv-2401.00001".into()],
            checks: vec![],
            updated_at: 0,
        };
        save(&dir, note).unwrap();
        let all = list(&dir);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].title, "KV Cache Compression");
        assert_eq!(all[0].kind, "analysis");
        delete(&dir, "kv-cache").unwrap();
        assert!(list(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
