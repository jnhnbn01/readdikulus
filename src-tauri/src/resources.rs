//! Automatic extraction of AI research resource links (GitHub repositories, Hugging Face
//! models/datasets/spaces, OpenReview threads, and official project pages) from paper text.

use crate::model::{Block, Doc};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PaperResource {
    /// `"github"` | `"huggingface"` | `"openreview"` | `"project"`
    pub kind: String,
    pub label: String,
    pub url: String,
}

fn url_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"https?://[^\s<>"'\)\]\},;]+"#).unwrap())
}

fn clean_url(raw: &str) -> String {
    raw.trim()
        .trim_end_matches(|c: char| matches!(c, '.' | ',' | ';' | ':' | ')' | ']' | '}'))
        .to_string()
}

fn classify_url(url: &str, context_lower: &str) -> Option<PaperResource> {
    let lower = url.to_lowercase();
    if lower.contains("arxiv.org/") || lower.contains("doi.org/") || lower.contains("creativecommons.org") {
        return None;
    }
    if lower.contains("github.com/") {
        // Ignore generic github.com root or issue/pull/blob anchors unless it's a repo path.
        let path = url.split("github.com/").nth(1).unwrap_or("");
        let parts: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
        if parts.len() < 2 {
            return None;
        }
        let repo_url = format!("https://github.com/{}/{}", parts[0], parts[1]);
        let label = format!("{}/{}", parts[0], parts[1]);
        return Some(PaperResource {
            kind: "github".into(),
            label,
            url: repo_url,
        });
    }
    if lower.contains("huggingface.co/") {
        let path = url.split("huggingface.co/").nth(1).unwrap_or("");
        let parts: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
        if parts.is_empty() {
            return None;
        }
        let label = if parts.len() >= 2 {
            format!("{}/{}", parts[0], parts[1])
        } else {
            parts[0].to_string()
        };
        return Some(PaperResource {
            kind: "huggingface".into(),
            label,
            url: url.to_string(),
        });
    }
    if lower.contains("openreview.net/forum") {
        return Some(PaperResource {
            kind: "openreview".into(),
            label: "OpenReview".into(),
            url: url.to_string(),
        });
    }
    if lower.contains(".github.io")
        || context_lower.contains("project page")
        || context_lower.contains("project website")
        || context_lower.contains("homepage")
        || context_lower.contains("demo:")
    {
        let host = url
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .split('/')
            .next()
            .unwrap_or("Project")
            .to_string();
        return Some(PaperResource {
            kind: "project".into(),
            label: host,
            url: url.to_string(),
        });
    }
    None
}

/// Extracts unique AI research resource links from the front-matter, abstract, and body blocks
/// (stopping before the References section so cited papers' repos aren't confused with this paper's).
pub fn extract_resources(doc: &Doc) -> Vec<PaperResource> {
    let mut out: Vec<PaperResource> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    let scan_text = |text: &str, out: &mut Vec<PaperResource>, seen: &mut HashSet<String>| {
        let lower = text.to_lowercase();
        for m in url_re().find_iter(text) {
            let url = clean_url(m.as_str());
            if url.len() < 12 {
                continue;
            }
            if let Some(res) = classify_url(&url, &lower) {
                let key = res.url.to_lowercase();
                if seen.insert(key) {
                    out.push(res);
                }
            }
        }
    };

    if !doc.source.is_empty() {
        scan_text(&doc.source, &mut out, &mut seen);
    }

    for b in &doc.blocks {
        match b {
            Block::Heading { unit, .. } => {
                let h = unit.sentences.join(" ").to_lowercase();
                if h.trim() == "references" || h.ends_with(" references") || h.contains("bibliography") {
                    break;
                }
                scan_text(&unit.sentences.join(" "), &mut out, &mut seen);
            }
            Block::Para { unit } => scan_text(&unit.sentences.join(" "), &mut out, &mut seen),
            Block::Static { text, .. } => scan_text(text, &mut out, &mut seen),
            Block::Figure { caption, .. } | Block::Table { caption, .. } => {
                if let Some(c) = caption {
                    scan_text(&c.sentences.join(" "), &mut out, &mut seen);
                }
            }
            Block::Equation { .. } => {}
        }
        if out.len() >= 8 {
            break;
        }
    }

    // Order cleanly: github -> huggingface -> project -> openreview
    let rank = |k: &str| match k {
        "github" => 0,
        "huggingface" => 1,
        "project" => 2,
        "openreview" => 3,
        _ => 4,
    };
    out.sort_by_key(|r| rank(&r.kind));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Unit;

    #[test]
    fn extracts_official_links_and_stops_at_references() {
        let doc = Doc {
            id: "arxiv-2501.00001".into(),
            title: "Test Paper".into(),
            source: "https://arxiv.org/abs/2501.00001".into(),
            math: vec![],
            anchors: Default::default(),
            reader: 0,
            pictures: false,
            blocks: vec![
                Block::Para {
                    unit: Unit {
                        id: 1,
                        sentences: vec![
                            "Code is at https://github.com/org/awesome-3dgs/tree/main and weights at https://huggingface.co/org/awesome-3dgs.".into(),
                            "Project page: https://org.github.io/awesome-3dgs/".into(),
                        ],
                    },
                },
                Block::Heading {
                    level: 1,
                    unit: Unit {
                        id: 2,
                        sentences: vec!["References".into()],
                    },
                },
                Block::Para {
                    unit: Unit {
                        id: 3,
                        sentences: vec!["Some cited repo https://github.com/other/cited-repo.".into()],
                    },
                },
            ],
        };
        let res = extract_resources(&doc);
        assert_eq!(res.len(), 3);
        assert_eq!(res[0].kind, "github");
        assert_eq!(res[0].url, "https://github.com/org/awesome-3dgs");
        assert_eq!(res[1].kind, "huggingface");
        assert_eq!(res[2].kind, "project");
    }
}
