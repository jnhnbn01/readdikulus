//! Hybrid local BM25 + conceptual/n-gram semantic search across the user's paper library,
//! translations, highlights, and Markdown child notes. Zero external network or heavy ML runtime.

use crate::lang::Lang;
use crate::library::Library;
use crate::model::Block;
use crate::zotero;
use serde::Serialize;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HybridHit {
    pub doc_id: String,
    pub title: String,
    pub score: f32,
    /// `"title"` | `"body"` | `"translation"` | `"annotation"` | `"note"`
    pub match_kind: String,
    pub snippet: String,
    pub unit_id: Option<u32>,
    pub sentence_index: Option<usize>,
}

/// Built-in AI/ML research concept synonym clusters for local semantic query expansion.
const CONCEPT_GROUPS: &[&[&str]] = &[
    &["3dgs", "gaussian", "splatting", "splat"],
    &["nerf", "radiance", "volumetric", "neural rendering"],
    &["kv", "cache", "kv-cache", "attention", "pagedattention", "flashattention"],
    &["quantization", "quantize", "int4", "int8", "fp8", "gptq", "awq", "bitnet"],
    &["lora", "qlora", "adapter", "peft", "fine-tuning", "finetuning", "파인튜닝"],
    &["diffusion", "denoising", "ddpm", "flow", "matching", "dit", "rectified"],
    &["rag", "retrieval", "augmented", "reranker", "embedding", "bm25"],
    &["vlm", "multimodal", "vision-language", "clip", "llava", "qwen-vl"],
    &["rlhf", "dpo", "grpo", "ppo", "alignment", "preference", "reward"],
    &["moe", "mixture", "experts", "routing", "sparse"],
    &["depth", "monocular", "stereo", "pointmap", "pointcloud", "reconstruction", "sfm", "slam"],
    &["distillation", "pruning", "compression", "speculative", "decoding", "latency"],
    &["agent", "tool", "reasoning", "cot", "chain-of-thought", "planning", "verifier"],
    &["transformer", "mamba", "ssm", "state-space", "long-context", "rope", "positional"],
    &["mesh", "cad", "procedural", "program", "geometry", "sdf", "occupancy"],
];

fn tokenize(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '-' && c != '_')
        .filter(|t| t.chars().count() >= 2)
        .map(|s| s.to_string())
        .collect()
}

fn expand_query_terms(query: &str) -> (Vec<String>, Vec<String>) {
    let base = tokenize(query);
    let mut expanded: HashSet<String> = HashSet::new();
    let base_set: HashSet<&str> = base.iter().map(String::as_str).collect();
    for group in CONCEPT_GROUPS {
        if group.iter().any(|g| {
            base_set.contains(*g)
                || base.iter().any(|b| b.contains(g) || g.contains(b.as_str()))
        }) {
            for &term in *group {
                for tok in tokenize(term) {
                    if !base_set.contains(tok.as_str()) {
                        expanded.insert(tok);
                    }
                }
            }
        }
    }
    (base, expanded.into_iter().collect())
}

fn trigrams(s: &str) -> HashSet<String> {
    let chars: Vec<char> = s.to_lowercase().chars().collect();
    let mut set = HashSet::new();
    if chars.len() < 3 {
        if !chars.is_empty() {
            set.insert(chars.into_iter().collect());
        }
        return set;
    }
    for w in chars.windows(3) {
        set.insert(w.iter().collect());
    }
    set
}

fn trigram_jaccard(q_tri: &HashSet<String>, text: &str) -> f32 {
    if q_tri.is_empty() || text.is_empty() {
        return 0.0;
    }
    let t_tri = trigrams(text);
    if t_tri.is_empty() {
        return 0.0;
    }
    let inter = q_tri.intersection(&t_tri).count() as f32;
    inter / (q_tri.len() as f32).sqrt() / (t_tri.len() as f32).sqrt()
}

fn score_chunk(
    text: &str,
    query_lower: &str,
    base: &[String],
    expanded: &[String],
    q_tri: &HashSet<String>,
) -> f32 {
    if text.trim().is_empty() {
        return 0.0;
    }
    let lower = text.to_lowercase();
    let mut score = 0.0f32;
    if lower.contains(query_lower) {
        score += 6.0;
    }
    let toks = tokenize(&lower);
    let len = (toks.len() as f32).max(1.0);
    let mut tf: HashMap<&str, usize> = HashMap::new();
    for t in &toks {
        *tf.entry(t.as_str()).or_insert(0) += 1;
    }
    let k1 = 1.5f32;
    let b = 0.75f32;
    let avgdl = 40.0f32;

    let mut matched_base = 0usize;
    for q in base {
        let freq = tf
            .iter()
            .filter(|(k, _)| **k == q.as_str() || k.contains(q.as_str()))
            .map(|(_, &c)| c)
            .sum::<usize>() as f32;
        if freq > 0.0 {
            matched_base += 1;
            let bm25 = (freq * (k1 + 1.0)) / (freq + k1 * (1.0 - b + b * (len / avgdl)));
            score += bm25 * 2.2;
        }
    }
    if base.len() > 1 && matched_base == base.len() {
        score += 3.0;
    }

    for exp in expanded {
        if tf.contains_key(exp.as_str()) {
            score += 0.9;
        }
    }

    // Light n-gram semantic overlap for fuzzy/morphological matching (e.g. Korean stems, typos).
    let tri_sim = trigram_jaccard(q_tri, &lower);
    if tri_sim > 0.14 {
        score += tri_sim * 3.2;
    }
    score
}

fn clip_snippet(s: &str, max_chars: usize) -> String {
    let clean = s.split_whitespace().collect::<Vec<_>>().join(" ");
    match clean.char_indices().nth(max_chars) {
        Some((i, _)) => format!("{}…", &clean[..i]),
        None => clean,
    }
}

/// Runs hybrid BM25 + conceptual expansion + n-gram similarity search across all local papers.
pub fn search_hybrid(lib: &Library, query: &str, lang: Lang, limit: usize) -> Vec<HybridHit> {
    let q = query.trim();
    if q.is_empty() {
        return Vec::new();
    }
    let q_lower = q.to_lowercase();
    let (base, expanded) = expand_query_terms(q);
    let q_tri = trigrams(q);
    let cap = limit.clamp(1, 60);

    let mut hits: Vec<HybridHit> = Vec::new();

    for meta in lib.list() {
        let mut best: Option<HybridHit> = None;
        let mut consider = |score: f32,
                            match_kind: &str,
                            snippet: String,
                            unit_id: Option<u32>,
                            sentence_index: Option<usize>| {
            if score < 0.85 {
                return;
            }
            if best.as_ref().is_none_or(|cur| score > cur.score) {
                best = Some(HybridHit {
                    doc_id: meta.id.clone(),
                    title: meta.title.clone(),
                    score,
                    match_kind: match_kind.to_string(),
                    snippet: clip_snippet(&snippet, 220),
                    unit_id,
                    sentence_index,
                });
            }
        };

        // 1. Title & authors (boosted)
        let title_score = score_chunk(&meta.title, &q_lower, &base, &expanded, &q_tri) * 1.45;
        consider(title_score, "title", meta.title.clone(), None, None);

        // 2. Saved annotations & child notes (boosted — user curated!)
        for ann in lib.annotations(&meta.id) {
            let combined = if ann.comment.is_empty() {
                ann.text.clone()
            } else if ann.text.is_empty() {
                ann.comment.clone()
            } else {
                format!("{} — {}", ann.text, ann.comment)
            };
            let s = score_chunk(&combined, &q_lower, &base, &expanded, &q_tri) * 1.2;
            consider(s, "annotation", combined, None, None);
        }
        for note in zotero::load_local_notes(lib, &meta.id) {
            let text = zotero::without_pictures(&note.markdown);
            let s = score_chunk(&text, &q_lower, &base, &expanded, &q_tri) * 1.15;
            consider(s, "note", text, None, None);
        }

        // 3. Full paper body & saved translation
        if let Ok(doc) = lib.doc(&meta.id) {
            let tr_map = lib.translations(&meta.id, crate::translate::Mode::Plain, lang);
            for b in &doc.blocks {
                let unit = match b {
                    Block::Heading { unit, .. } | Block::Para { unit } => Some(unit),
                    Block::Figure { caption, .. } | Block::Table { caption, .. } => caption.as_ref(),
                    Block::Static { .. } | Block::Equation { .. } => None,
                };
                if let Some(u) = unit {
                    for (si, sent) in u.sentences.iter().enumerate() {
                        let s = score_chunk(sent, &q_lower, &base, &expanded, &q_tri);
                        consider(s, "body", sent.clone(), Some(u.id), Some(si));
                    }
                    if let Some(tr_sents) = tr_map.get(&u.id) {
                        for (si, sent) in tr_sents.iter().enumerate() {
                            let s = score_chunk(sent, &q_lower, &base, &expanded, &q_tri);
                            consider(s, "translation", sent.clone(), Some(u.id), Some(si));
                        }
                    }
                }
            }
        }

        if let Some(h) = best {
            hits.push(h);
        }
    }

    hits.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    hits.truncate(cap);
    hits
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_ai_research_concepts_and_ranks_semantically() {
        let (base, exp) = expand_query_terms("3DGS real-time rendering");
        assert!(base.contains(&"3dgs".to_string()));
        assert!(exp.contains(&"gaussian".to_string()));
        assert!(exp.contains(&"splatting".to_string()));

        let q_tri = trigrams("kv cache quantization");
        let (b2, e2) = expand_query_terms("kv cache quantization");
        let s_match = score_chunk(
            "We apply INT4 GPTQ to compress attention key-value memory for long context.",
            "kv cache quantization",
            &b2,
            &e2,
            &q_tri,
        );
        let s_miss = score_chunk(
            "The weather forecast predicts mild rain tomorrow afternoon.",
            "kv cache quantization",
            &b2,
            &e2,
            &q_tri,
        );
        assert!(s_match > s_miss + 1.5);
    }
}
