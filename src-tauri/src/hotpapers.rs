//! Hot & Trending AI Papers feed aggregator (alphaXiv + Hugging Face Daily Papers).
//!
//! Fetches trending papers from both alphaXiv (`api.alphaxiv.org/papers/v3/feed`) and
//! Hugging Face Daily Papers (`huggingface.co/api/daily_papers`) in parallel, normalizes
//! every entry to its canonical arXiv ID / URL when available (falling back to alphaXiv or
//! Hugging Face URLs only when no arXiv ID exists), and deduplicates papers trending on both.

use crate::arxiv;
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const ALPHAXIV_FEED: &str = "https://api.alphaxiv.org/papers/v3/feed";
const HF_DAILY_PAPERS: &str = "https://huggingface.co/api/daily_papers";
const MAX_BODY: u64 = 6 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotPaper {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub authors: Vec<String>,
    pub published: String,
    pub arxiv_id: Option<String>,
    pub arxiv_url: Option<String>,
    pub alphaxiv_url: Option<String>,
    pub huggingface_url: Option<String>,
    /// `"alphaxiv"` | `"huggingface"` (may contain both when trending on both platforms)
    pub sources: Vec<String>,
    pub alphaxiv_votes: Option<u64>,
    pub alphaxiv_views: Option<u64>,
    pub hf_upvotes: Option<u64>,
    pub hf_comments: Option<u64>,
    pub github_url: Option<String>,
    pub github_stars: Option<u64>,
    pub topics: Vec<String>,
    pub organizations: Vec<String>,
    pub score: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotPapersFeed {
    pub items: Vec<HotPaper>,
    pub warnings: Vec<String>,
    pub fetched_at: u64,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn strip_version(id: &str) -> String {
    if let Some(pos) = id.rfind('v') {
        if pos > 0 && id[pos + 1..].chars().all(|c| c.is_ascii_digit()) && !id[pos + 1..].is_empty()
        {
            return id[..pos].to_string();
        }
    }
    id.to_string()
}

fn normalize_title_key(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn clean_date(raw: &str) -> String {
    let s = raw.trim();
    if s.len() >= 10 {
        s[..10].to_string()
    } else {
        s.to_string()
    }
}

fn clean_url(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.starts_with("https://") || s.starts_with("http://") {
        Some(s.to_string())
    } else {
        None
    }
}

fn http() -> reqwest::blocking::Client {
    reqwest::blocking::Client::builder()
        .user_agent(concat!("Readdikulus/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(7))
        .timeout(Duration::from_secs(14))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()
        .expect("static client")
}

fn fetch_json(client: &reqwest::blocking::Client, url: &str) -> Result<serde_json::Value, String> {
    let resp = client
        .get(url)
        .header("Accept", "application/json")
        .send()
        .map_err(|e| format!("Network error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let mut body = Vec::new();
    resp.take(MAX_BODY)
        .read_to_end(&mut body)
        .map_err(|e| format!("Read error: {e}"))?;
    serde_json::from_slice(&body).map_err(|e| format!("JSON parse error: {e}"))
}

fn parse_alphaxiv_feed(v: &serde_json::Value) -> Vec<HotPaper> {
    let Some(arr) = v.get("papers").and_then(|x| x.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len());
    for p in arr {
        let title = p
            .get("title")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if title.is_empty() {
            continue;
        }
        let title = crate::model::plain_words(&title);
        let summary = p
            .get("feed_description")
            .and_then(|x| x.as_str())
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                p.get("paper_summary")
                    .and_then(|ps| ps.get("summary"))
                    .and_then(|x| x.as_str())
                    .filter(|s| !s.trim().is_empty())
            })
            .or_else(|| p.get("abstract").and_then(|x| x.as_str()))
            .unwrap_or("")
            .trim()
            .to_string();

        let universal_id = p
            .get("universal_paper_id")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .trim();
        let canonical_id = p
            .get("canonical_id")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .trim();
        let source_id = p
            .get("source_id")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .trim();
        let raw_id = p.get("id").and_then(|x| x.as_str()).unwrap_or("").trim();

        // Map to canonical arXiv ID whenever available
        let arxiv_id = arxiv::parse_id(universal_id)
            .or_else(|| arxiv::parse_id(canonical_id))
            .or_else(|| arxiv::parse_id(source_id))
            .map(|s| strip_version(&s));
        let arxiv_url = arxiv_id
            .as_ref()
            .map(|id| format!("https://arxiv.org/abs/{id}"));

        let external_link = clean_url(p.get("external_link").and_then(|x| x.as_str()))
            .or_else(|| clean_url(p.get("external_blog").and_then(|x| x.as_str())));
        let alphaxiv_url = if !universal_id.is_empty() {
            Some(format!("https://www.alphaxiv.org/abs/{universal_id}"))
        } else {
            external_link
        };

        let metrics = p.get("metrics");
        let votes = metrics
            .and_then(|m| {
                m.get("public_total_votes")
                    .and_then(|x| x.as_u64())
                    .or_else(|| m.get("total_votes").and_then(|x| x.as_u64()))
            })
            .unwrap_or(0);
        let views = metrics.and_then(|m| {
            m.get("visits_count").and_then(|vc| {
                vc.get("last_7_days")
                    .and_then(|x| x.as_u64())
                    .or_else(|| vc.get("all").and_then(|x| x.as_u64()))
            })
        });

        let authors = p
            .get("authors")
            .and_then(|x| x.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                    .filter(|s| !s.is_empty())
                    .take(8)
                    .collect()
            })
            .unwrap_or_default();

        let published = p
            .get("publication_date")
            .or_else(|| p.get("first_publication_date"))
            .and_then(|x| x.as_str())
            .map(clean_date)
            .unwrap_or_default();

        let github_url = clean_url(p.get("github_url").and_then(|x| x.as_str()));
        let github_stars = p
            .get("github_stars")
            .and_then(|x| x.as_u64())
            .filter(|&s| s > 0);

        let topics = p
            .get("topics")
            .and_then(|x| x.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(str::trim))
                    .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("Computer Science"))
                    .take(4)
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default();

        let organizations = p
            .get("organization_info")
            .and_then(|x| x.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|o| o.get("name").and_then(|x| x.as_str()).map(str::trim))
                    .filter(|s| !s.is_empty())
                    .take(2)
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default();

        let id = match &arxiv_id {
            Some(aid) => format!("arxiv:{aid}"),
            None => format!(
                "alphaxiv:{}",
                if !universal_id.is_empty() {
                    universal_id
                } else {
                    raw_id
                }
            ),
        };

        out.push(HotPaper {
            id,
            title,
            summary: crate::model::plain_words(&summary),
            authors,
            published,
            arxiv_id,
            arxiv_url,
            alphaxiv_url,
            huggingface_url: None,
            sources: vec!["alphaxiv".into()],
            alphaxiv_votes: Some(votes),
            alphaxiv_views: views,
            hf_upvotes: None,
            hf_comments: None,
            github_url,
            github_stars,
            topics,
            organizations,
            score: votes,
        });
    }
    out
}

fn parse_hf_daily_papers(v: &serde_json::Value) -> Vec<HotPaper> {
    let Some(arr) = v.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len());
    for entry in arr {
        let paper = entry.get("paper").unwrap_or(entry);
        let title = entry
            .get("title")
            .or_else(|| paper.get("title"))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if title.is_empty() {
            continue;
        }
        let title = crate::model::plain_words(&title);
        let summary = entry
            .get("summary")
            .or_else(|| paper.get("summary"))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .trim()
            .to_string();

        let raw_pid = paper.get("id").and_then(|x| x.as_str()).unwrap_or("").trim();
        let arxiv_id = arxiv::parse_id(raw_pid).map(|s| strip_version(&s));
        let arxiv_url = arxiv_id
            .as_ref()
            .map(|id| format!("https://arxiv.org/abs/{id}"));
        let huggingface_url = if !raw_pid.is_empty() {
            Some(format!("https://huggingface.co/papers/{raw_pid}"))
        } else {
            None
        };

        let upvotes = paper
            .get("upvotes")
            .and_then(|x| x.as_u64())
            .unwrap_or(0);
        let comments = entry.get("numComments").and_then(|x| x.as_u64());

        let authors = paper
            .get("authors")
            .and_then(|x| x.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|au| {
                        au.get("name")
                            .and_then(|x| x.as_str())
                            .or_else(|| au.as_str())
                            .map(|s| s.trim().to_string())
                    })
                    .filter(|s| !s.is_empty())
                    .take(8)
                    .collect()
            })
            .unwrap_or_default();

        let published = entry
            .get("publishedAt")
            .or_else(|| paper.get("publishedAt"))
            .and_then(|x| x.as_str())
            .map(clean_date)
            .unwrap_or_default();

        let github_url = clean_url(paper.get("githubRepo").and_then(|x| x.as_str()));
        let github_stars = paper
            .get("githubStars")
            .and_then(|x| x.as_u64())
            .filter(|&s| s > 0);

        let topics = paper
            .get("ai_keywords")
            .and_then(|x| x.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(str::trim))
                    .filter(|s| !s.is_empty())
                    .take(4)
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default();

        let organizations = entry
            .get("organization")
            .or_else(|| paper.get("organization"))
            .and_then(|o| o.get("fullname").or_else(|| o.get("name")))
            .and_then(|x| x.as_str())
            .map(|s| vec![s.trim().to_string()])
            .unwrap_or_default();

        let id = match &arxiv_id {
            Some(aid) => format!("arxiv:{aid}"),
            None => format!("hf:{raw_pid}"),
        };

        out.push(HotPaper {
            id,
            title,
            summary: crate::model::plain_words(&summary),
            authors,
            published,
            arxiv_id,
            arxiv_url,
            alphaxiv_url: None,
            huggingface_url,
            sources: vec!["huggingface".into()],
            alphaxiv_votes: None,
            alphaxiv_views: None,
            hf_upvotes: Some(upvotes),
            hf_comments: comments,
            github_url,
            github_stars,
            topics,
            organizations,
            score: upvotes,
        });
    }
    out
}

fn merge_feeds(ax_items: Vec<HotPaper>, hf_items: Vec<HotPaper>) -> Vec<HotPaper> {
    let mut merged: Vec<HotPaper> = Vec::with_capacity(ax_items.len() + hf_items.len());
    let mut by_arxiv: HashMap<String, usize> = HashMap::new();
    let mut by_title: HashMap<String, usize> = HashMap::new();

    for item in ax_items {
        let idx = merged.len();
        if let Some(ref aid) = item.arxiv_id {
            by_arxiv.insert(aid.to_lowercase(), idx);
        }
        let nt = normalize_title_key(&item.title);
        if nt.len() >= 14 {
            by_title.insert(nt, idx);
        }
        merged.push(item);
    }

    for item in hf_items {
        let nt = normalize_title_key(&item.title);
        let existing_idx = item
            .arxiv_id
            .as_deref()
            .and_then(|a| by_arxiv.get(&a.to_lowercase()).copied())
            .or_else(|| if nt.len() >= 14 { by_title.get(&nt).copied() } else { None });

        if let Some(idx) = existing_idx {
            let dst = &mut merged[idx];
            if !dst.sources.iter().any(|s| s == "huggingface") {
                dst.sources.push("huggingface".into());
            }
            if dst.huggingface_url.is_none() {
                dst.huggingface_url = item.huggingface_url;
            }
            if dst.arxiv_id.is_none() && item.arxiv_id.is_some() {
                dst.arxiv_id = item.arxiv_id;
                dst.arxiv_url = item.arxiv_url;
            }
            dst.hf_upvotes = item.hf_upvotes;
            dst.hf_comments = item.hf_comments;
            if dst.github_url.is_none() {
                dst.github_url = item.github_url;
            }
            if let Some(st) = item.github_stars {
                dst.github_stars = Some(dst.github_stars.unwrap_or(0).max(st));
            }
            if dst.summary.is_empty() && !item.summary.is_empty() {
                dst.summary = item.summary;
            }
            for tp in item.topics {
                if dst.topics.len() < 4 && !dst.topics.iter().any(|x| x.eq_ignore_ascii_case(&tp)) {
                    dst.topics.push(tp);
                }
            }
            for org in item.organizations {
                if dst.organizations.len() < 2
                    && !dst.organizations.iter().any(|x| x.eq_ignore_ascii_case(&org))
                {
                    dst.organizations.push(org);
                }
            }
            // Cross-platform trending papers get a slight combined score boost
            dst.score = dst.alphaxiv_votes.unwrap_or(0) + dst.hf_upvotes.unwrap_or(0) + 25;
        } else {
            let idx = merged.len();
            if let Some(ref aid) = item.arxiv_id {
                by_arxiv.insert(aid.to_lowercase(), idx);
            }
            if nt.len() >= 14 {
                by_title.insert(nt, idx);
            }
            merged.push(item);
        }
    }

    merged.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| b.published.cmp(&a.published))
    });
    merged
}

/// Fetches hot & trending papers from alphaXiv and Hugging Face Daily Papers in parallel.
/// `interval`: `"3d"` | `"7d"` | `"30d"`
pub fn fetch_hot_papers(interval: &str) -> HotPapersFeed {
    let ax_interval = match interval {
        "3d" => "3%20Days",
        "30d" => "30%20Days",
        _ => "7%20Days",
    };
    let ax_url = format!("{ALPHAXIV_FEED}?sort=Hot&interval={ax_interval}&pageSize=40&pageNum=0");
    let hf_url = match interval {
        "3d" => format!("{HF_DAILY_PAPERS}?limit=50"),
        _ => format!("{HF_DAILY_PAPERS}?sort=trending&limit=50"),
    };

    let client = http();
    let (ax_res, hf_res) = std::thread::scope(|s| {
        let c1 = &client;
        let c2 = &client;
        let h1 = s.spawn(move || fetch_json(c1, &ax_url).map(|v| parse_alphaxiv_feed(&v)));
        let h2 = s.spawn(move || fetch_json(c2, &hf_url).map(|v| parse_hf_daily_papers(&v)));
        (
            h1.join().unwrap_or_else(|_| Err("alphaXiv worker panicked".into())),
            h2.join().unwrap_or_else(|_| Err("Hugging Face worker panicked".into())),
        )
    });

    let mut warnings = Vec::new();
    let ax_items = match ax_res {
        Ok(items) => items,
        Err(e) => {
            warnings.push(format!("alphaXiv: {e}"));
            Vec::new()
        }
    };
    let hf_items = match hf_res {
        Ok(items) => items,
        Err(e) => {
            warnings.push(format!("Hugging Face: {e}"));
            Vec::new()
        }
    };

    let items = merge_feeds(ax_items, hf_items);
    HotPapersFeed {
        items,
        warnings,
        fetched_at: now_secs(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_merges_alphaxiv_and_hf_with_arxiv_priority() {
        let ax_json: serde_json::Value = serde_json::json!({
            "papers": [
                {
                    "id": "uuid-1",
                    "title": "AutoCV-Bench: Autonomous CV",
                    "feed_description": "A benchmark for CV agents.",
                    "universal_paper_id": "2612.29408",
                    "canonical_id": "2612.29408v1",
                    "metrics": { "public_total_votes": 38, "visits_count": { "last_7_days": 375 } },
                    "authors": ["Alice", "Bob"],
                    "publication_date": "2026-12-17T18:54:49.000Z",
                    "topics": ["agents", "Computer Science", "cs.CV"]
                },
                {
                    "id": "uuid-2",
                    "title": "Non-arXiv Research Blog Post",
                    "feed_description": "Blog without arXiv ID.",
                    "universal_paper_id": "blog-post-123",
                    "metrics": { "public_total_votes": 20 },
                    "authors": ["Carol"],
                    "publication_date": "2026-12-18T00:00:00.000Z"
                }
            ]
        });
        let hf_json: serde_json::Value = serde_json::json!([
            {
                "paper": {
                    "id": "2612.29408",
                    "title": "AutoCV-Bench: Autonomous CV",
                    "summary": "Full summary from HF.",
                    "upvotes": 112,
                    "githubRepo": "https://github.com/org/autocv",
                    "githubStars": 420,
                    "authors": [{ "name": "Alice" }]
                },
                "publishedAt": "2026-12-17T00:00:00.000Z",
                "numComments": 7
            }
        ]);

        let ax = parse_alphaxiv_feed(&ax_json);
        let hf = parse_hf_daily_papers(&hf_json);
        let merged = merge_feeds(ax, hf);

        assert_eq!(merged.len(), 2);
        // Merged cross-platform item is ranked first with arXiv URL + both vote counts
        assert_eq!(merged[0].arxiv_id.as_deref(), Some("2612.29408"));
        assert_eq!(merged[0].arxiv_url.as_deref(), Some("https://arxiv.org/abs/2612.29408"));
        assert_eq!(merged[0].sources, vec!["alphaxiv", "huggingface"]);
        assert_eq!(merged[0].alphaxiv_votes, Some(38));
        assert_eq!(merged[0].hf_upvotes, Some(112));
        assert_eq!(merged[0].github_stars, Some(420));

        // Non-arXiv item falls back to alphaXiv URL cleanly
        assert_eq!(merged[1].arxiv_id, None);
        assert_eq!(merged[1].arxiv_url, None);
        assert_eq!(
            merged[1].alphaxiv_url.as_deref(),
            Some("https://www.alphaxiv.org/abs/blog-post-123")
        );
    }
}
