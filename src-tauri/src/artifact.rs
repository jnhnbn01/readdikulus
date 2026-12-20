//! Interactive Paper Visual Explainer Artifact storage & LLM generation.
//!
//! Each artifact is a self-contained HTML/CSS/SVG/JS interactive explainer saved under
//! `<app_data>/artifacts/<safe_doc_id>.<lang>.json`. Real paper figures are referenced via
//! lightweight placeholders (`{{FIG_1}}`, `{{FIG_1_2}}`, …) so base64 image blobs are never
//! sent to the LLM; the frontend injects them safely at render & export time via a JSON figure
//! registry (`window.RD_FIGS`) inside an isolated `sandbox="allow-scripts"` `srcDoc` iframe.

use crate::lang::Lang;
use crate::llm::Backend;
use crate::model::{Block, Doc};
use crate::prompts::{self, PromptId};
use crate::resources;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{SystemTime, UNIX_EPOCH};

/// Minimum base64/URI length to treat a figure image as a real paper figure rather than a tiny
/// decorative GitHub/HuggingFace badge icon.
const MIN_REAL_FIG_URI_LEN: usize = 3_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperArtifact {
    pub doc_id: String,
    pub lang: String,
    pub title: String,
    pub html: String,
    #[serde(default)]
    pub prev_html: Option<String>,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FigureCatalogItem {
    pub index: usize,
    pub placeholder: String,
    pub sub_images: Vec<String>,
    pub caption: String,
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
        "paper".into()
    } else {
        s
    }
}

fn artifact_dir(app_data: &Path) -> PathBuf {
    app_data.join("artifacts")
}

fn artifact_path(app_data: &Path, doc_id: &str, lang: Lang) -> PathBuf {
    artifact_dir(app_data).join(format!("{}.{}.json", safe_id(doc_id), lang.code()))
}

pub fn load(app_data: &Path, doc_id: &str, lang: Lang) -> Option<PaperArtifact> {
    let path = artifact_path(app_data, doc_id, lang);
    if let Ok(bytes) = std::fs::read(&path) {
        if let Ok(a) = serde_json::from_slice::<PaperArtifact>(&bytes) {
            return Some(a);
        }
    }
    // Fallback: if the user switched UI language, still surface any saved artifact for this paper.
    let prefix = format!("{}.", safe_id(doc_id));
    let entries = std::fs::read_dir(artifact_dir(app_data)).ok()?;
    let mut best: Option<PaperArtifact> = None;
    for ent in entries.flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        if name.starts_with(&prefix) && name.ends_with(".json") {
            if let Ok(bytes) = std::fs::read(ent.path()) {
                if let Ok(a) = serde_json::from_slice::<PaperArtifact>(&bytes) {
                    if best
                        .as_ref()
                        .map(|b| a.updated_at > b.updated_at)
                        .unwrap_or(true)
                    {
                        best = Some(a);
                    }
                }
            }
        }
    }
    best
}

/// Renames any saved artifacts when a paper's local doc_id changes (e.g., arXiv -> Zotero).
pub fn migrate_doc_id(app_data: &Path, old_doc_id: &str, new_doc_id: &str) {
    if old_doc_id == new_doc_id {
        return;
    }
    let dir = artifact_dir(app_data);
    let old_prefix = format!("{}.", safe_id(old_doc_id));
    let new_safe = safe_id(new_doc_id);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    for ent in entries.flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        if let Some(rest) = name.strip_prefix(&old_prefix) {
            if rest.ends_with(".json") {
                if let Ok(bytes) = std::fs::read(ent.path()) {
                    if let Ok(mut art) = serde_json::from_slice::<PaperArtifact>(&bytes) {
                        art.doc_id = new_doc_id.to_string();
                        let dst = dir.join(format!("{new_safe}.{rest}"));
                        if let Ok(out) = serde_json::to_vec_pretty(&art) {
                            let _ = std::fs::write(&dst, out);
                            let _ = std::fs::remove_file(ent.path());
                        }
                    }
                }
            }
        }
    }
}

pub fn save(app_data: &Path, mut artifact: PaperArtifact) -> Result<PaperArtifact, String> {
    artifact.updated_at = now_secs();
    let dir = artifact_dir(app_data);
    std::fs::create_dir_all(&dir).map_err(|_| "Couldn't create artifacts folder".to_string())?;
    let lang = Lang::from_code(&artifact.lang).unwrap_or(Lang::Ko);
    let path = artifact_path(app_data, &artifact.doc_id, lang);
    let bytes = serde_json::to_vec_pretty(&artifact)
        .map_err(|_| "Couldn't serialize artifact".to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &bytes).map_err(|_| "Couldn't write artifact file".to_string())?;
    std::fs::rename(&tmp, &path).map_err(|_| "Couldn't save artifact file".to_string())?;
    Ok(artifact)
}

pub fn delete(app_data: &Path, doc_id: &str, lang: Lang) -> Result<(), String> {
    let path = artifact_path(app_data, doc_id, lang);
    if path.exists() {
        std::fs::remove_file(path).map_err(|_| "Couldn't delete artifact".to_string())?;
    }
    Ok(())
}

/// Reverts the artifact to its previous saved revision (1-step undo).
pub fn undo(app_data: &Path, doc_id: &str, lang: Lang) -> Result<Option<PaperArtifact>, String> {
    let Some(mut cur) = load(app_data, doc_id, lang) else {
        return Ok(None);
    };
    let Some(prev) = cur.prev_html.take() else {
        return Ok(Some(cur));
    };
    let old_cur = std::mem::replace(&mut cur.html, prev);
    cur.prev_html = Some(old_cur);
    save(app_data, cur).map(Some)
}

/// True when a `Block::Figure` represents a genuine paper figure (not a tiny link badge icon).
pub fn is_real_figure(images: &[String], caption: Option<&crate::model::Unit>) -> bool {
    if images.is_empty() {
        return false;
    }
    let has_caption = caption
        .map(|u| !u.sentences.join(" ").trim().is_empty())
        .unwrap_or(false);
    let has_substantial_img = images.iter().any(|u| u.len() >= MIN_REAL_FIG_URI_LEN);
    has_caption || has_substantial_img
}

/// Builds a lightweight catalog of the paper's real extracted figures (without raw base64 blobs).
/// Uses the exact same filtering logic as the frontend `buildFigureMap` so indices match 1:1.
pub fn extract_figure_catalog(doc: &Doc) -> Vec<FigureCatalogItem> {
    let mut out = Vec::new();
    let mut idx = 0usize;
    for b in &doc.blocks {
        if let Block::Figure { images, caption } = b {
            if !is_real_figure(images, caption.as_ref()) {
                continue;
            }
            idx += 1;
            let placeholder = format!("{{{{FIG_{idx}}}}}");
            let sub_images = (1..=images.len())
                .map(|m| format!("{{{{FIG_{idx}_{m}}}}}"))
                .collect();
            let cap = caption
                .as_ref()
                .map(|u| u.sentences.join(" "))
                .unwrap_or_default();
            let cap_clipped: String = cap.chars().take(480).collect();
            out.push(FigureCatalogItem {
                index: idx,
                placeholder,
                sub_images,
                caption: cap_clipped,
            });
            if out.len() >= 14 {
                break;
            }
        }
    }
    out
}

fn clip(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars).collect();
        out.push_str("\n…");
        out
    }
}

/// Builds a compact, figure-centric paper digest (~17k chars max) so artifact generation is fast,
/// never times out on huge papers, and preserves every Figure discussion, Method equation, and key table.
pub fn artifact_digest(doc: &Doc) -> String {
    let mut core = String::new();
    let mut fig_discussions = String::new();
    let mut tables = String::new();
    let mut table_count = 0usize;
    let mut fig_idx = 0usize;

    for b in &doc.blocks {
        match b {
            Block::Heading { level, unit } => {
                let h = unit.sentences.join(" ");
                let low = h.to_lowercase();
                if low == "references"
                    || low.ends_with(" references")
                    || low == "bibliography"
                    || low.starts_with("acknowledg")
                {
                    break;
                }
                let prefix = "#".repeat((*level).clamp(1, 3) as usize);
                core.push_str(&format!("\n{prefix} {h}\n"));
            }
            Block::Para { unit } => {
                let p = unit.sentences.join(" ");
                let low = p.to_lowercase();
                if low.contains("figure ") || low.contains("fig.") || low.contains("fig ") {
                    fig_discussions.push_str(&p);
                    fig_discussions.push('\n');
                }
                if core.len() < 11_000 {
                    core.push_str(&p);
                    core.push('\n');
                }
            }
            Block::Equation { tex } => {
                if core.len() < 12_000 {
                    core.push_str(&format!("$$ {} $$\n", tex.join(" ")));
                }
            }
            Block::Figure { images, caption } => {
                if is_real_figure(images, caption.as_ref()) {
                    fig_idx += 1;
                    if let Some(cap) = caption {
                        fig_discussions.push_str(&format!(
                            "[Figure {fig_idx} / {{{{FIG_{fig_idx}}}}}] {}\n",
                            cap.sentences.join(" ")
                        ));
                    }
                }
            }
            Block::Table { caption, rows } => {
                if table_count < 5 {
                    table_count += 1;
                    if let Some(cap) = caption {
                        tables.push_str(&format!("\n[Table {table_count}] {}\n", cap.sentences.join(" ")));
                    }
                    for row in rows.iter().take(10) {
                        tables.push_str("| ");
                        tables.push_str(&row.join(" | "));
                        tables.push_str(" |\n");
                    }
                }
            }
            Block::Static { .. } => {}
        }
    }

    let mut out = clip(&core, 9_000);
    if !fig_discussions.trim().is_empty() {
        out.push_str("\n\n--- FIGURE EXPLANATIONS IN PAPER ---\n");
        out.push_str(&clip(&fig_discussions, 5_500));
    }
    if !tables.trim().is_empty() {
        out.push_str("\n\n--- KEY QUANTITATIVE TABLES ---\n");
        out.push_str(&clip(&tables, 4_000));
    }
    out
}

/// Strips optional markdown ```html code fences or stray wrapper prose and validates completeness
/// so half-truncated responses (missing closing `</script>` or `</html>`) are rejected cleanly.
pub fn extract_html(raw: &str) -> Option<String> {
    let mut s = raw.trim();
    if let Some(fence_pos) = s.find("```") {
        let after = &s[fence_pos + 3..];
        if let Some(nl) = after.find('\n') {
            let inner = &after[nl + 1..];
            if let Some(end) = inner.rfind("```") {
                s = inner[..end].trim();
            } else {
                s = inner.trim();
            }
        }
    }
    let low = s.to_lowercase();
    let start = low
        .find("<!doctype html")
        .or_else(|| low.find("<html"))
        .or_else(|| low.find("<body"))
        .or_else(|| low.find("<div"))?;
    let sliced = &s[start..];
    let sliced_low = sliced.to_lowercase();
    let final_html = if let Some(end_idx) = sliced_low.rfind("</html>") {
        &sliced[..end_idx + "</html>".len()]
    } else {
        sliced
    };
    let clean = final_html.trim().to_string();
    let clean_low = clean.to_lowercase();
    if clean.len() < 120 {
        return None;
    }
    // Reject outputs truncated mid-<script> (unclosed script tag breaks all interactivity).
    let open_scripts = clean_low.matches("<script").count();
    let close_scripts = clean_low.matches("</script>").count();
    if open_scripts > close_scripts {
        return None;
    }
    Some(clean)
}

/// Generates a fresh interactive visual explainer artifact or revises an existing one.
pub fn generate_or_revise(
    app_data: &Path,
    backend: &Backend,
    doc: &Doc,
    lang: Lang,
    instruction: &str,
    theme: &str,
    fresh: bool,
) -> Result<PaperArtifact, String> {
    let existing = load(app_data, &doc.id, lang);
    let current_html = if fresh {
        String::new()
    } else {
        existing.as_ref().map(|a| a.html.clone()).unwrap_or_default()
    };
    let mode = if !current_html.is_empty() && !instruction.trim().is_empty() {
        "revise"
    } else {
        "create"
    };

    let digest = artifact_digest(doc);
    let figures = extract_figure_catalog(doc);
    let links = resources::extract_resources(doc);
    let system = prompts::effective(PromptId::Artifact, lang);

    let payload = serde_json::json!({
        "mode": mode,
        "paper": {
            "id": doc.id,
            "title": doc.title,
            "text": digest,
            "resources": links.iter().map(|r| serde_json::json!({ "kind": r.kind, "url": r.url })).collect::<Vec<_>>(),
        },
        "figures": figures,
        "instruction": instruction.trim(),
        "currentHtml": current_html,
        "theme": if theme == "dark" { "dark" } else { "light" },
    });
    let input = serde_json::to_string(&payload)
        .map_err(|_| "Couldn't encode artifact generation request".to_string())?;
    let raw = backend.complete(&system, &input, &AtomicBool::new(false))?;
    let html = extract_html(&raw).ok_or_else(|| {
        "The model response was incomplete or not valid interactive HTML. Try regenerating.".to_string()
    })?;

    let prev_html = existing.map(|a| a.html).filter(|h| !h.is_empty() && h != &html);
    let artifact = PaperArtifact {
        doc_id: doc.id.clone(),
        lang: lang.code().to_string(),
        title: doc.title.clone(),
        html,
        prev_html,
        updated_at: now_secs(),
    };
    save(app_data, artifact)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Block, Doc, Unit};

    #[test]
    fn extracts_html_from_fenced_and_prose_replies_and_rejects_truncated_script() {
        let raw = "Here is your interactive explainer:\n```html\n<!DOCTYPE html><html><head><style>body{margin:0;}</style></head><body><div class=\"wrap\"><h1>Hello Interactive World — Test Artifact</h1><p>Interactive diagram module</p></div><script>console.log('ok');</script></body></html>\n```\nHope this helps!";
        let html = extract_html(raw).unwrap();
        assert!(html.starts_with("<!DOCTYPE html>"));
        assert!(html.ends_with("</html>"));

        let truncated = "<!DOCTYPE html><html><body><div>Test content that is long enough to pass length check but cut off mid script</div><script>const x = [1, 2, ";
        assert!(extract_html(truncated).is_none());
    }

    #[test]
    fn extracts_figure_catalog_without_base64_or_tiny_badges() {
        let big = format!("data:image/png;base64,{}", "A".repeat(4000));
        let doc = Doc {
            id: "arxiv-2401.00001".into(),
            title: "Test Paper".into(),
            source: "https://arxiv.org/abs/2401.00001".into(),
            math: Default::default(),
            anchors: Default::default(),
            blocks: vec![
                // Tiny uncaptioned badge icon should be skipped
                Block::Figure {
                    images: vec!["data:image/png;base64,TINY".into()],
                    caption: None,
                },
                Block::Figure {
                    images: vec![big.clone(), big.clone()],
                    caption: Some(Unit { id: 1, sentences: vec!["Figure 1: Architecture overview.".into()] }),
                },
                Block::Figure {
                    images: vec![],
                    caption: None,
                },
                Block::Figure {
                    images: vec![big],
                    caption: Some(Unit { id: 2, sentences: vec!["Figure 2: Ablation results.".into()] }),
                },
            ],
        };
        let cat = extract_figure_catalog(&doc);
        assert_eq!(cat.len(), 2);
        assert_eq!(cat[0].placeholder, "{{FIG_1}}");
        assert_eq!(cat[0].sub_images, vec!["{{FIG_1_1}}", "{{FIG_1_2}}"]);
        assert_eq!(cat[1].placeholder, "{{FIG_2}}");
        assert!(!cat[0].caption.contains("base64"));
    }

    #[test]
    fn round_trips_and_undoes_artifact_on_disk() {
        let dir = std::env::temp_dir().join(format!("readdikulus-art-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let a = PaperArtifact {
            doc_id: "arxiv-2401.00001".into(),
            lang: "ko".into(),
            title: "Test".into(),
            html: "<!DOCTYPE html><html><body>v2</body></html>".into(),
            prev_html: Some("<!DOCTYPE html><html><body>v1</body></html>".into()),
            updated_at: 0,
        };
        save(&dir, a).unwrap();
        let loaded = load(&dir, "arxiv-2401.00001", Lang::Ko).unwrap();
        assert!(loaded.html.contains("v2"));
        let undone = undo(&dir, "arxiv-2401.00001", Lang::Ko).unwrap().unwrap();
        assert!(undone.html.contains("v1"));
        delete(&dir, "arxiv-2401.00001", Lang::Ko).unwrap();
        assert!(load(&dir, "arxiv-2401.00001", Lang::Ko).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
