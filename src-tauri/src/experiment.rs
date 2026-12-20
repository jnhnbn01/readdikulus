//! Dedicated 0→1 Experiment Analysis, Reproduction & Benchmark Plan workspace backend.
//!
//! Plans persist under `<app_data>/experiments/<id>.json` and use the editable
//! `prompts/<lang>/experiment_plan.md` harness backed by table-preserving paper digests
//! (`matrix::matrix_digest`) and extracted official GitHub/Hugging Face/Project URLs.

use crate::lang::Lang;
use crate::llm::Backend;
use crate::prompts::{self, PromptId};
use crate::synthesis::{self, ClaimCheck, EvidenceSnippet, PaperContext};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExperimentPlan {
    pub id: String,
    pub title: String,
    /// `"full"` | `"repro"` | `"benchmark"` | `"ablation"`
    #[serde(default)]
    pub focus: String,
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
        format!("exp-{}", now_secs())
    } else {
        s
    }
}

fn exp_dir(app_data: &Path) -> PathBuf {
    app_data.join("experiments")
}

pub fn list(app_data: &Path) -> Vec<ExperimentPlan> {
    let dir = exp_dir(app_data);
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<ExperimentPlan> = entries
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("json"))
        .filter_map(|e| std::fs::read(e.path()).ok())
        .filter_map(|b| serde_json::from_slice::<ExperimentPlan>(&b).ok())
        .collect();
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

pub fn save(app_data: &Path, mut plan: ExperimentPlan) -> Result<ExperimentPlan, String> {
    plan.id = safe_id(&plan.id);
    plan.updated_at = now_secs();
    if plan.focus.trim().is_empty() {
        plan.focus = "full".into();
    }
    let dir = exp_dir(app_data);
    std::fs::create_dir_all(&dir).map_err(|_| "Couldn't create experiments folder".to_string())?;
    let path = dir.join(format!("{}.json", plan.id));
    let bytes = serde_json::to_vec_pretty(&plan)
        .map_err(|_| "Couldn't serialize experiment plan".to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &bytes).map_err(|_| "Couldn't write experiment plan".to_string())?;
    std::fs::rename(&tmp, &path).map_err(|_| "Couldn't save experiment plan".to_string())?;
    Ok(plan)
}

pub fn delete(app_data: &Path, id: &str) -> Result<(), String> {
    let path = exp_dir(app_data).join(format!("{}.json", safe_id(id)));
    if path.exists() {
        std::fs::remove_file(path).map_err(|_| "Couldn't delete experiment plan".to_string())?;
    }
    Ok(())
}

fn default_focus_instruction(focus: &str) -> &'static str {
    match focus.trim() {
        "repro" => "Focus on a step-by-step reproduction guide: code/environment setup, minimal sanity check (1-batch overfit), lightweight baseline match, full benchmark reproduction, and practical single-GPU scaling tips.",
        "benchmark" => "Focus on how to use the selected paper(s) as fair baselines and core references: fixed comparison conditions checklist, unified dataset/metric protocol, recommended ablation table, and concrete follow-up research hypotheses.",
        "ablation" => "Focus on deep quantitative analysis of results and ablations: isolate the 1–2 load-bearing components vs minor tricks, hyperparameter sensitivities, failure modes, and hidden bottlenecks.",
        _ => "Write a well-structured Experiment Analysis & Reproduction Guide covering Experimental Setup Summary, Results & Ablation Analysis, Step-by-Step Reproduction Guide, and Baseline Comparison & Extension Strategy.",
    }
}

/// Generates or refines a structured 0→1 Experiment Analysis & Reproduction Playbook.
pub fn generate_with_agent(
    backend: &Backend,
    topic: &str,
    focus: &str,
    instruction: &str,
    existing_note: &str,
    papers: &[PaperContext],
    snippets: &[EvidenceSnippet],
    lang: Lang,
) -> Result<String, String> {
    if papers.is_empty() && existing_note.trim().is_empty() && instruction.trim().is_empty() {
        return Err("Select at least one paper first".into());
    }
    let eff_instruction = if instruction.trim().is_empty() {
        default_focus_instruction(focus)
    } else {
        instruction.trim()
    };
    let system = prompts::effective(PromptId::ExperimentPlan, lang);
    let payload = serde_json::json!({
        "task": "draft",
        "topic": topic.trim(),
        "kind": "experiment",
        "focus": focus.trim(),
        "instruction": eff_instruction,
        "existingNote": existing_note.trim(),
        "papers": papers,
        "snippets": snippets.iter().take(48).collect::<Vec<_>>(),
    });
    let input = serde_json::to_string(&payload)
        .map_err(|_| "Couldn't encode experiment plan request".to_string())?;
    let reply = backend.complete(&system, &input, &AtomicBool::new(false))?;
    let clean = reply.trim().to_string();
    if clean.is_empty() {
        return Err("No experiment plan came back. Try again".into());
    }
    Ok(clean)
}

/// Cross-verifies numeric claims, datasets, and hyperparameters in `markdown` against the papers.
pub fn verify_with_agent(
    backend: &Backend,
    markdown: &str,
    papers: &[PaperContext],
    snippets: &[EvidenceSnippet],
    lang: Lang,
) -> Result<Vec<ClaimCheck>, String> {
    synthesis::verify_with_agent(backend, markdown, papers, snippets, lang)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn experiment_plans_persist_and_delete() {
        let dir = std::env::temp_dir().join(format!("readdikulus-exp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let plan = ExperimentPlan {
            id: "dpt-repro".into(),
            title: "DPT 0→1 Repro Plan".into(),
            focus: "repro".into(),
            markdown: "## Stage 0\n- [ ] Overfit 1 batch [[arxiv-2103.13413|Table 1]]".into(),
            paper_ids: vec!["arxiv-2103.13413".into()],
            checks: vec![],
            updated_at: 0,
        };
        save(&dir, plan).unwrap();
        let all = list(&dir);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].title, "DPT 0→1 Repro Plan");
        assert_eq!(all[0].focus, "repro");
        delete(&dir, "dpt-repro").unwrap();
        assert!(list(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
