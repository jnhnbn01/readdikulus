//! What a bibliography entry points at: title, authors, year, abstract and citation count from
//! OpenAlex, so a citation can be judged and opened without leaving the paper.

use crate::files::Held;
use regex::Regex;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

const WORKS: &str = "https://api.openalex.org/works";
const FIELDS: &str = "id,title,doi,publication_year,authorships,cited_by_count,abstract_inverted_index,primary_location,locations";

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct RefCard {
    pub title: String,
    pub authors: Vec<String>,
    pub year: Option<i64>,
    pub venue: String,
    pub cited_by: u64,
    pub summary: String,
    pub arxiv_id: Option<String>,
    pub url: Option<String>,
}

static ARXIV: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:arxiv[:\s.]*|arxiv\.org/(?:abs|pdf)/|abs/)(\d{4}\.\d{4,5})").unwrap());
static DOI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?i)\b(10\.\d{4,9}/[^\s"<>]+)"#).unwrap());
static QUOTED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"["“]([^"”]{12,300})["”]"#).unwrap());
/// The end of a sentence, but not of an initial ("J. Smith").
static STOP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[.?!]\s+").unwrap());

fn squash(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// Parts of an entry that may be its title, the likeliest first.
fn titles(entry: &str) -> Vec<String> {
    if let Some(c) = QUOTED.captures(entry) {
        return vec![c[1].trim().trim_end_matches([',', '.']).to_string()];
    }
    let mut parts: Vec<String> = Vec::new();
    let mut from = 0;
    for m in STOP.find_iter(entry) {
        let before = &entry[from..m.start()];
        let last = before.rsplit(|c: char| c.is_whitespace() || c == '-').next().unwrap_or("");
        if last.chars().count() <= 1 || matches!(last.to_lowercase().as_str(), "eds" | "ed" | "jr" | "vol" | "no" | "pp" | "proc") {
            continue;
        }
        parts.push(before.to_string());
        from = m.end();
    }
    parts.push(entry[from..].to_string());
    let venue = Regex::new(r"(?i)^\W*(?:in\b|arxiv|corr\b|proceedings|advances in|ieee|acm|journal|transactions|preprint|url|https?:|\d)").unwrap();
    let scored = |p: &String| {
        let words: Vec<&str> = p.split_whitespace().collect();
        let commas = p.matches(',').count();
        // Titles are mostly lower-case words with few commas; author lists are the opposite.
        let lower = words.iter().filter(|w| w.chars().next().is_some_and(char::is_lowercase)).count();
        let initials = words.iter().filter(|w| w.trim_matches(|c: char| !c.is_alphabetic()).chars().count() == 1).count();
        lower as i32 * 2 + words.len().min(12) as i32 - commas as i32 * 4 - initials as i32 * 4 - if venue.is_match(p) { 12 } else { 0 }
    };
    parts.retain(|p| p.split_whitespace().count() >= 2 && squash(p).len() >= 10);
    // The first part is the authors, unless it is all there is.
    parts.sort_by_key(|p| -scored(p));
    parts.truncate(2);
    parts.into_iter().map(|p| p.trim().trim_end_matches([',', '.']).to_string()).collect()
}

/// OpenAlex stores an abstract as word positions.
fn abstract_of(v: &serde_json::Value) -> String {
    let mut words: Vec<(u64, &str)> = v
        .as_object()
        .into_iter()
        .flatten()
        .flat_map(|(w, at)| at.as_array().into_iter().flatten().filter_map(move |n| Some((n.as_u64()?, w.as_str()))))
        .collect();
    words.sort_unstable();
    let text = words.iter().map(|(_, w)| *w).collect::<Vec<_>>().join(" ");
    let text = text.trim().trim_start_matches("Abstract").trim_start_matches([':', '.', ' ']);
    if text.chars().count() > 1200 { format!("{}…", text.chars().take(1200).collect::<String>().trim_end()) } else { text.to_string() }
}

fn card(w: &serde_json::Value) -> Option<RefCard> {
    let title = w["title"].as_str()?.trim().to_string();
    let urls = || {
        w["locations"].as_array().into_iter().flatten().flat_map(|l| [&l["landing_page_url"], &l["pdf_url"]]).filter_map(|u| u.as_str())
    };
    let arxiv_id = urls().find_map(|u| ARXIV.captures(u)).map(|c| c[1].to_string()).or_else(|| {
        let doi = w["doi"].as_str()?.to_lowercase();
        doi.split("10.48550/arxiv.").nth(1).map(String::from)
    });
    Some(RefCard {
        title,
        authors: w["authorships"].as_array().into_iter().flatten().filter_map(|a| a["author"]["display_name"].as_str().map(String::from)).take(30).collect(),
        year: w["publication_year"].as_i64(),
        // Some proceedings are named twice, with a slash between.
        venue: w["primary_location"]["source"]["display_name"].as_str().unwrap_or_default().split('/').next().unwrap_or_default().trim().to_string(),
        cited_by: w["cited_by_count"].as_u64().unwrap_or(0),
        summary: abstract_of(&w["abstract_inverted_index"]),
        arxiv_id,
        url: w["doi"].as_str().or_else(|| w["primary_location"]["landing_page_url"].as_str()).filter(|u| u.starts_with("https://")).map(String::from),
    })
}

/// Of the works found for a title, the one whose title really is in the entry. Copies of a paper
/// are common: the one with an abstract and the most citations stands for all, and takes over the
/// arXiv ID of another.
fn pick(entry: &str, works: &[serde_json::Value]) -> Option<RefCard> {
    let entry = squash(entry);
    let mut same: Vec<RefCard> = works
        .iter()
        .filter_map(card)
        .filter(|c| {
            let t = squash(&c.title);
            t.len() >= 8 && entry.contains(&t)
        })
        .collect();
    // "Attention" is in many entries; the longest title that fits is the cited one.
    let longest = same.iter().map(|c| squash(&c.title).len()).max()?;
    same.retain(|c| squash(&c.title).len() == longest);
    same.sort_by_key(|c| std::cmp::Reverse((!c.summary.is_empty(), c.cited_by)));
    let arxiv = same.iter().find_map(|c| c.arxiv_id.clone());
    let cited = same.iter().map(|c| c.cited_by).max().unwrap_or(0);
    let mut best = same.into_iter().next()?;
    best.arxiv_id = best.arxiv_id.or(arxiv);
    best.cited_by = cited;
    Some(best)
}

enum Got {
    Json(serde_json::Value),
    Nothing,
}

fn get(http: &reqwest::blocking::Client, url: url::Url) -> Result<Got, String> {
    let offline = || "Couldn't reach OpenAlex to look this reference up".to_string();
    let resp = http.get(url).send().map_err(|_| offline())?;
    if resp.status() == 404 {
        return Ok(Got::Nothing);
    }
    if !resp.status().is_success() {
        return Err(offline());
    }
    let body = resp.bytes().map_err(|_| offline())?;
    serde_json::from_slice(&body).map(Got::Json).map_err(|_| offline())
}

/// Looks an entry up. `None` when nothing matches it for certain.
pub fn look_up(entry: &str) -> Result<Option<RefCard>, String> {
    static KNOWN: LazyLock<Mutex<HashMap<String, Option<RefCard>>>> = LazyLock::new(Default::default);
    let entry: String = entry.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(1200).collect();
    let key = squash(&entry);
    if key.len() < 12 {
        return Ok(None);
    }
    if let Some(c) = KNOWN.held().get(&key) {
        return Ok(c.clone());
    }
    let http = reqwest::blocking::Client::builder()
        .user_agent(concat!("openpaper/", env!("CARGO_PKG_VERSION"), " (paper reader)"))
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| "Couldn't start a connection".to_string())?;
    let found = find(&http, &entry)?;
    let mut known = KNOWN.held();
    if known.len() > 2000 {
        known.clear();
    }
    known.insert(key, found.clone());
    Ok(found)
}

fn find(http: &reqwest::blocking::Client, entry: &str) -> Result<Option<RefCard>, String> {
    let arxiv = ARXIV.captures(entry).map(|c| c[1].to_string());
    let doi = arxiv
        .as_ref()
        .map(|id| format!("10.48550/arXiv.{id}"))
        .or_else(|| DOI.captures(entry).map(|c| c[1].trim_end_matches(['.', ',', ';', ')']).to_string()));
    if let Some(doi) = doi {
        let mut url = url::Url::parse(WORKS).unwrap();
        url.path_segments_mut().unwrap().push(&format!("doi:{doi}"));
        url.query_pairs_mut().append_pair("select", FIELDS);
        if let Got::Json(w) = get(http, url)? {
            if let Some(mut c) = card(&w) {
                c.arxiv_id = c.arxiv_id.or(arxiv.clone());
                return Ok(Some(c));
            }
        }
    }
    for title in titles(entry) {
        // Commas and pipes mean "and" and "or" in a filter.
        let words: String = title.chars().map(|c| if c.is_alphanumeric() || c == '-' { c } else { ' ' }).collect();
        let words = words.split_whitespace().take(24).collect::<Vec<_>>().join(" ");
        let mut url = url::Url::parse(WORKS).unwrap();
        url.query_pairs_mut().append_pair("filter", &format!("title.search:{words}")).append_pair("per-page", "8").append_pair("select", FIELDS);
        if let Got::Json(b) = get(http, url)? {
            if let Some(mut c) = b["results"].as_array().and_then(|w| pick(entry, w)) {
                c.arxiv_id = c.arxiv_id.or(arxiv);
                return Ok(Some(c));
            }
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_title_is_found_in_an_entry() {
        for (entry, title) in [
            ("A. Vaswani, N. Shazeer, and N. Parmar. Attention is all you need. In NeurIPS, 2017.", "Attention is all you need"),
            ("[12] K. He, X. Zhang, S. Ren, and J. Sun, “Deep residual learning for image recognition,” in CVPR, 2016, pp. 770–778.", "Deep residual learning for image recognition"),
            ("Jacob Devlin, Ming-Wei Chang, et al. BERT: Pre-training of deep bidirectional transformers for language understanding. arXiv preprint arXiv:1810.04805, 2018.", "BERT: Pre-training of deep bidirectional transformers for language understanding"),
        ] {
            assert_eq!(titles(entry)[0], title);
        }
    }

    #[test]
    fn only_a_title_that_is_in_the_entry_counts() {
        let w = |title: &str, cited: u64, url: &str, words: serde_json::Value| {
            serde_json::json!({ "title": title, "cited_by_count": cited, "publication_year": 2017, "doi": null,
                "authorships": [{ "author": { "display_name": "A B" } }], "abstract_inverted_index": words,
                "primary_location": { "source": null, "landing_page_url": null }, "locations": [{ "landing_page_url": url, "pdf_url": null }] })
        };
        let entry = "A. Vaswani. Attention is all you need. In NeurIPS, 2017.";
        let works = [
            w("Attention is all you need for videos", 9000, "https://x.org", serde_json::Value::Null),
            w("Attention Is All You Need", 5, "https://arxiv.org/abs/1706.03762", serde_json::Value::Null),
            w("Attention is all you need", 90, "https://y.org", serde_json::json!({ "models": [1], "Dominant": [0], "use": [2] })),
        ];
        let c = pick(entry, &works).unwrap();
        assert_eq!((c.cited_by, c.arxiv_id.as_deref(), c.summary.as_str()), (90, Some("1706.03762"), "Dominant models use"));
        assert_eq!(pick("B. C. Something else entirely. 2020.", &works), None);
    }

    /// Asks OpenAlex: `cargo test -- --ignored live_references --nocapture`.
    #[test]
    #[ignore]
    fn live_references() {
        for (entry, want) in [
            ("Alexey Dosovitskiy, Lucas Beyer, Alexander Kolesnikov, et al. An image is worth 16x16 words: Transformers for image recognition at scale. In ICLR, 2021.", "An Image is Worth"),
            ("Kaiming He, Xiangyu Zhang, Shaoqing Ren, and Jian Sun. Deep residual learning for image recognition. In CVPR, 2016.", "Deep Residual"),
            ("Vaswani, A., Shazeer, N., Parmar, N. et al. (2017). Attention is all you need. NeurIPS 30.", "Attention"),
            ("Nobody, N. A paper that was never written about purple turnips in orbit. 2019.", ""),
        ] {
            let got = look_up(entry).unwrap();
            println!("{got:?}");
            assert_eq!(got.is_some(), !want.is_empty(), "{entry}");
            assert!(got.is_none_or(|c| c.title.to_lowercase().contains(&want.to_lowercase())));
        }
    }
}
