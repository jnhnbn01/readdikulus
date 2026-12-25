//! Persistent AI Literature Matrix storage & LLM-backed structured row extraction.
//!
//! Matrices live under `<app_data>/matrices/<id>.json` and map each paper to structured AI
//! research columns (`value` + `evidence` section/table/figure anchor + `confidence`) using the
//! editable `prompts/<lang>/matrix_extract.md` harness.

use crate::lang::Lang;
use crate::llm::Backend;
use crate::model::{Block, Doc};
use crate::prompts::{self, PromptId};
use crate::resources;
use crate::translate;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatrixColumn {
    pub key: String,
    pub label: String,
    #[serde(default)]
    pub hint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MatrixCell {
    pub value: String,
    #[serde(default)]
    pub evidence: String,
    /// `"high"` | `"medium"` | `"low"` | `""`
    #[serde(default)]
    pub confidence: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatrixRow {
    pub paper_id: String,
    pub title: String,
    #[serde(default)]
    pub short_title: String,
    #[serde(default)]
    pub year: String,
    #[serde(default)]
    pub rating: u8,
    #[serde(default)]
    pub cells: HashMap<String, MatrixCell>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiteratureMatrix {
    pub id: String,
    pub name: String,
    pub columns: Vec<MatrixColumn>,
    pub rows: Vec<MatrixRow>,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatrixSummary {
    pub id: String,
    pub name: String,
    pub row_count: usize,
    pub col_count: usize,
    pub updated_at: u64,
}

pub fn default_columns() -> Vec<MatrixColumn> {
    vec![
        MatrixColumn {
            key: "method".into(),
            label: "Method / Backbone".into(),
            hint: "Core architecture, backbone, representation, and key technical novelty".into(),
        },
        MatrixColumn {
            key: "objective".into(),
            label: "Objective / Loss".into(),
            hint: "Training objective, loss function, supervision, or optimization scheme".into(),
        },
        MatrixColumn {
            key: "datasets".into(),
            label: "Datasets".into(),
            hint: "Primary training and evaluation benchmarks".into(),
        },
        MatrixColumn {
            key: "metrics".into(),
            label: "Headline Metrics".into(),
            hint: "Main quantitative results and delta vs. strongest baselines".into(),
        },
        MatrixColumn {
            key: "compute".into(),
            label: "Compute / Scale".into(),
            hint: "Model size, GPU hardware, training cost, or inference latency/FPS".into(),
        },
        MatrixColumn {
            key: "code".into(),
            label: "Official Code".into(),
            hint: "Official GitHub/Hugging Face/Project URL or availability".into(),
        },
        MatrixColumn {
            key: "limitations".into(),
            label: "Limitations".into(),
            hint: "Concrete failure modes, assumptions, or open limitations".into(),
        },
    ]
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
        "default".into()
    } else {
        s
    }
}

fn matrices_dir(app_data: &Path) -> PathBuf {
    app_data.join("matrices")
}

fn matrix_path(app_data: &Path, id: &str) -> PathBuf {
    matrices_dir(app_data).join(format!("{}.json", safe_id(id)))
}

pub fn list(app_data: &Path) -> Vec<MatrixSummary> {
    let dir = matrices_dir(app_data);
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return out;
    };
    for ent in entries.flatten() {
        let p = ent.path();
        if p.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(bytes) = std::fs::read(&p) {
            if let Ok(m) = serde_json::from_slice::<LiteratureMatrix>(&bytes) {
                out.push(MatrixSummary {
                    id: m.id,
                    name: m.name,
                    row_count: m.rows.len(),
                    col_count: m.columns.len(),
                    updated_at: m.updated_at,
                });
            }
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

pub fn delete(app_data: &Path, id: &str) -> Result<(), String> {
    let path = matrix_path(app_data, id);
    if path.exists() {
        std::fs::remove_file(&path).map_err(|_| "Couldn't delete matrix file".to_string())?;
    }
    Ok(())
}

pub fn load(app_data: &Path, id: &str, name: &str) -> LiteratureMatrix {
    let path = matrix_path(app_data, id);
    if let Ok(bytes) = std::fs::read(&path) {
        if let Ok(m) = serde_json::from_slice::<LiteratureMatrix>(&bytes) {
            return m;
        }
    }
    LiteratureMatrix {
        id: safe_id(id),
        name: if name.trim().is_empty() {
            "Literature Matrix".into()
        } else {
            name.trim().to_string()
        },
        columns: default_columns(),
        rows: Vec::new(),
        updated_at: now_secs(),
    }
}

pub fn save(app_data: &Path, mut matrix: LiteratureMatrix) -> Result<LiteratureMatrix, String> {
    matrix.id = safe_id(&matrix.id);
    matrix.updated_at = now_secs();
    let path = matrix_path(app_data, &matrix.id);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| "Couldn't create matrices folder".to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(&matrix)
        .map_err(|_| "Couldn't serialize matrix".to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &bytes).map_err(|_| "Couldn't write matrix file".to_string())?;
    std::fs::rename(&tmp, &path).map_err(|_| "Couldn't save matrix file".to_string())?;
    Ok(matrix)
}

#[derive(Deserialize)]
struct ExtractReply {
    #[serde(default)]
    cells: HashMap<String, MatrixCell>,
}

fn clip(s: &str, max_chars: usize) -> String {
    match s.char_indices().nth(max_chars) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_string(),
    }
}

/// Builds a high-signal extraction digest that preserves Abstract, Method, ALL Tables,
/// Experiments, and Limitations even on very long papers (stopping before References).
pub fn matrix_digest(doc: &Doc) -> String {
    let mut main_body = String::new();
    let mut tables_and_tail = String::new();
    let mut in_high_value_tail = false;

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
                in_high_value_tail = low.contains("experiment")
                    || low.contains("evaluation")
                    || low.contains("result")
                    || low.contains("ablation")
                    || low.contains("limitation")
                    || low.contains("discussion")
                    || low.contains("conclusion")
                    || low.contains("implementation")
                    || low.contains("training")
                    || low.contains("compute");
                let prefix = "#".repeat((*level).clamp(1, 4) as usize);
                let line = format!("\n{prefix} {h}\n");
                if in_high_value_tail {
                    tables_and_tail.push_str(&line);
                } else {
                    main_body.push_str(&line);
                }
            }
            Block::Para { unit } => {
                let p = unit.sentences.join(" ");
                if in_high_value_tail {
                    tables_and_tail.push_str(&p);
                    tables_and_tail.push('\n');
                } else {
                    main_body.push_str(&p);
                    main_body.push('\n');
                }
            }
            Block::Table { caption, rows } => {
                tables_and_tail.push('\n');
                if let Some(cap) = caption {
                    tables_and_tail.push_str("[Table] ");
                    tables_and_tail.push_str(&cap.sentences.join(" "));
                    tables_and_tail.push('\n');
                }
                for row in rows.iter().take(18) {
                    tables_and_tail.push_str("| ");
                    tables_and_tail.push_str(&row.join(" | "));
                    tables_and_tail.push_str(" |\n");
                }
            }
            Block::Figure { caption, .. } => {
                if let Some(cap) = caption {
                    let line = format!("[Figure] {}\n", cap.sentences.join(" "));
                    if in_high_value_tail {
                        tables_and_tail.push_str(&line);
                    } else {
                        main_body.push_str(&line);
                    }
                }
            }
            Block::Equation { tex, .. } => {
                let eq = format!("$$ {} $$\n", tex.join(" "));
                if in_high_value_tail {
                    tables_and_tail.push_str(&eq);
                } else {
                    main_body.push_str(&eq);
                }
            }
            Block::Static { .. } => {}
        }
    }

    let head = clip(&main_body, 22_000);
    let tail = clip(&tables_and_tail, 20_000);
    if tail.trim().is_empty() {
        head
    } else {
        format!("{head}\n\n--- TABLES, EXPERIMENTS & LIMITATIONS ---\n{tail}")
    }
}

/// Extracts structured matrix cells for one downloaded paper using `prompts/<lang>/matrix_extract.md`.
pub fn extract_row(
    backend: &Backend,
    doc: &Doc,
    columns: &[MatrixColumn],
    lang: Lang,
) -> Result<HashMap<String, MatrixCell>, String> {
    let digest = matrix_digest(doc);
    let links = resources::extract_resources(doc);
    let system = prompts::with_json_guard(
        prompts::effective(PromptId::MatrixExtract, lang),
        "\"cells\"",
        r#"Reply with ONLY this JSON: {"cells": {"<column_key>": {"value": string, "evidence": string, "confidence": "high"|"medium"|"low"}}}"#,
    );
    let payload = serde_json::json!({
        "paper": {
            "id": doc.id,
            "title": doc.title,
            "text": digest,
            "resources": links.iter().map(|r| serde_json::json!({ "kind": r.kind, "url": r.url })).collect::<Vec<_>>(),
        },
        "columns": columns,
    });
    let input = serde_json::to_string(&payload)
        .map_err(|_| "Couldn't encode matrix extraction request".to_string())?;
    let raw = backend.complete(&system, &input, &AtomicBool::new(false))?;
    let slice = translate::extract_json(&raw)
        .ok_or_else(|| "The agent did not return valid matrix JSON".to_string())?;
    let mut parsed: ExtractReply = serde_json::from_str(slice)
        .map_err(|_| "Couldn't parse extracted matrix row".to_string())?;

    // Normalize confidence values and enrich `code` column with verified extracted URL when missing.
    for cell in parsed.cells.values_mut() {
        let conf = cell.confidence.trim().to_lowercase();
        cell.confidence = match conf.as_str() {
            "high" | "medium" | "low" => conf,
            _ => {
                if cell.value.trim().is_empty() || cell.value.trim() == "—" {
                    "low".into()
                } else {
                    "high".into()
                }
            }
        };
    }
    if let Some(repo) = links
        .iter()
        .find(|r| r.kind == "github" || r.kind == "huggingface" || r.kind == "project")
    {
        let entry = parsed.cells.entry("code".into()).or_default();
        if entry.value.trim().is_empty() || entry.value.trim() == "—" {
            entry.value = repo.url.clone();
            entry.confidence = "high".into();
        }
    }
    Ok(parsed.cells)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_matrix_on_disk() {
        let dir = std::env::temp_dir().join(format!("readdikulus-mat-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut m = load(&dir, "col-3dgs", "3DGS Survey");
        assert_eq!(m.columns.len(), 7);
        let mut cells = HashMap::new();
        cells.insert(
            "method".into(),
            MatrixCell {
                value: "3D Gaussian Splatting".into(),
                evidence: "§3".into(),
                confidence: "high".into(),
            },
        );
        m.rows.push(MatrixRow {
            paper_id: "arxiv-2308.04079".into(),
            title: "3D Gaussian Splatting".into(),
            short_title: "3DGS".into(),
            year: "2023".into(),
            rating: 5,
            cells,
        });
        save(&dir, m).unwrap();
        let loaded = load(&dir, "col-3dgs", "3DGS Survey");
        assert_eq!(loaded.rows.len(), 1);
        assert_eq!(loaded.rows[0].cells["method"].evidence, "§3");
        assert_eq!(loaded.rows[0].cells["method"].confidence, "high");
        assert_eq!(list(&dir).len(), 1);
        delete(&dir, "col-3dgs").unwrap();
        assert_eq!(list(&dir).len(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
