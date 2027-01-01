//! arXiv search through the public Atom API (export.arxiv.org/api/query).

use crate::model::plain_words;
use crate::arxiv;
use scraper::{ElementRef, Html, Selector};
use serde::Serialize;
use std::time::Duration;

const PAGE: usize = 25;
/// The arXiv categories the arXiv screen is limited to.
pub const AI_TAGS: [&str; 11] = [
    "cs.AI", "cs.LG", "cs.CL", "cs.CV", "cs.RO", "cs.IR", "cs.NE", "cs.MA", "cs.SD", "eess.AS", "stat.ML",
];
/// How long the newest papers may take before the daily list is shown instead.
const NEWEST_WAIT: Duration = Duration::from_secs(12);
/// How long a search may take: nothing can stand in for it, so it gets more time.
const SEARCH_WAIT: Duration = Duration::from_secs(25);
/// Shown when arXiv answers 429 or 503; callers may wait and try again.
pub const BUSY: &str = "arXiv is busy. Search again in a few seconds";
const MAX_FEED: u64 = 4 * 1024 * 1024;
const ATOM: &str = "http://www.w3.org/2005/Atom";
const ARXIV: &str = "http://arxiv.org/schemas/atom";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    /// Identifier without version, e.g. `1706.03762` or `hep-th/9901001`.
    pub id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub summary: String,
    /// `YYYY-MM-DD` of the first version.
    pub published: String,
    pub category: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub total: usize,
    pub start: usize,
    pub hits: Vec<Hit>,
}

/// A page of the arXiv screen.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiPage {
    /// Unknown for the daily list, which also counts papers that were only revised.
    pub total: Option<usize>,
    pub hits: Vec<Hit>,
    /// Where the next page starts, if there is one.
    pub next: Option<usize>,
    /// Set when the search was refused and this is arXiv's list of one day instead: that day.
    pub day: Option<String>,
}

/// Builds the `search_query` value: every word must match somewhere (title, abstract, authors…).
/// `"quoted phrases"` stay together.
pub fn build_query(input: &str) -> Option<String> {
    let mut terms = Vec::new();
    let mut rest = input.trim();
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix('"') {
            let end = after.find('"').unwrap_or(after.len());
            let phrase: String = after[..end]
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if !phrase.is_empty() {
                terms.push(format!("all:\"{phrase}\""));
            }
            rest = after.get(end + 1..).unwrap_or("").trim_start();
        } else {
            let end = rest
                .find(|c: char| c.is_whitespace() || c == '"')
                .unwrap_or(rest.len());
            let word: String = rest[..end]
                .chars()
                .filter(|c| c.is_alphanumeric() || matches!(c, '-' | '.' | '\''))
                .collect();
            if !word.is_empty() {
                terms.push(format!("all:{word}"));
            }
            rest = rest[end..].trim_start();
        }
    }
    (!terms.is_empty()).then(|| terms.join(" AND "))
}

fn text(node: roxmltree::Node, ns: &str, name: &str) -> String {
    node.children()
        .find(|c| c.has_tag_name((ns, name)))
        .and_then(|c| c.text())
        .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
        .unwrap_or_default()
}

pub(crate) fn strip_version(id: &str) -> &str {
    match id.rfind('v') {
        Some(i) if i > 0 && id[i + 1..].chars().all(|c| c.is_ascii_digit()) && i + 1 < id.len() => {
            &id[..i]
        }
        _ => id,
    }
}

pub fn parse_feed(xml: &str) -> Result<Page, String> {
    let doc = roxmltree::Document::parse(xml)
        .map_err(|_| "Couldn't read the search results".to_string())?;
    let feed = doc.root_element();
    let num = |name: &str| {
        feed.children()
            .find(|c| {
                c.tag_name().name() == name
                    && c.tag_name()
                        .namespace()
                        .is_some_and(|n| n.contains("opensearch"))
            })
            .and_then(|c| c.text())
            .and_then(|t| t.trim().parse::<usize>().ok())
            .unwrap_or(0)
    };
    let hits = feed
        .children()
        .filter(|c| c.has_tag_name((ATOM, "entry")))
        .filter_map(|e| {
            let raw = text(e, ATOM, "id");
            let id = arxiv::parse_id(&raw)?;
            Some(Hit {
                id: strip_version(&id).to_string(),
                title: plain_words(&text(e, ATOM, "title")),
                authors: e
                    .children()
                    .filter(|a| a.has_tag_name((ATOM, "author")))
                    .map(|a| text(a, ATOM, "name"))
                    .filter(|n| !n.is_empty())
                    .collect(),
                summary: plain_words(&text(e, ATOM, "summary")),
                published: text(e, ATOM, "published").chars().take(10).collect(),
                category: e
                    .children()
                    .find(|c| c.has_tag_name((ARXIV, "primary_category")))
                    .and_then(|c| c.attribute("term"))
                    .unwrap_or_default()
                    .to_string(),
            })
        })
        .collect();
    Ok(Page {
        total: num("totalResults"),
        start: num("startIndex"),
        hits,
    })
}

/// Those of `tags` that are AI categories, in their usual order.
fn chosen(tags: &[String]) -> Vec<&'static str> {
    AI_TAGS.into_iter().filter(|t| tags.iter().any(|x| x == t)).collect()
}

/// The `search_query` for papers in any of the chosen AI categories, or in all of them when none is
/// chosen; an empty `input` matches every paper.
fn ai_query(input: &str, tags: &[String]) -> Result<String, String> {
    let picked = chosen(tags);
    let picked = if picked.is_empty() { AI_TAGS.to_vec() } else { picked };
    let cats = picked.iter().map(|t| format!("cat:{t}")).collect::<Vec<_>>().join(" OR ");
    let cats = if picked.len() > 1 { format!("({cats})") } else { cats };
    if input.trim().is_empty() {
        return Ok(cats);
    }
    let words = build_query(input).ok_or_else(|| "Enter a search term".to_string())?;
    Ok(format!("{cats} AND {words}"))
}

fn ai_search(input: &str, tags: &[String], relevance: bool, start: usize) -> Result<AiPage, String> {
    let mut url = url::Url::parse("https://export.arxiv.org/api/query").expect("static url");
    let newest = input.trim().is_empty();
    url.query_pairs_mut()
        .append_pair("search_query", &ai_query(input, tags)?)
        .append_pair("sortBy", if relevance && !newest { "relevance" } else { "submittedDate" })
        .append_pair("sortOrder", "descending")
        .append_pair("start", &start.to_string())
        .append_pair("max_results", &PAGE.to_string());
    let page = fetch_page_within(url, Some(if newest && start == 0 { NEWEST_WAIT } else { SEARCH_WAIT }))?;
    let next = start + page.hits.len();
    Ok(AiPage {
        next: (!page.hits.is_empty() && next < page.total).then_some(next),
        total: Some(page.total),
        hits: page.hits,
        day: None,
    })
}

/// AI papers for the arXiv screen: the newest ones, or those matching `input`.
/// `daily` asks for the next page of a list that came from arXiv's daily pages.
pub fn ai_papers(input: &str, tags: &[String], relevance: bool, start: usize, daily: bool) -> Result<AiPage, String> {
    if daily {
        return daily_list(tags, start);
    }
    if !input.trim().is_empty() || start > 0 {
        // Nothing else can answer a search, so give arXiv a moment and ask again.
        let mut waits = [3, 6].map(Duration::from_secs).into_iter();
        loop {
            match ai_search(input, tags, relevance, start) {
                Err(e) if e == BUSY => match waits.next() {
                    Some(wait) => std::thread::sleep(wait),
                    None => return Err(e),
                },
                other => return other,
            }
        }
    }
    let refused = match ai_search(input, tags, relevance, start) {
        // It now and then answers with an empty page, too.
        Ok(page) if !page.hits.is_empty() => return Ok(page),
        Ok(_) => BUSY.to_string(),
        Err(e) => e,
    };
    match daily_list(tags, 0) {
        Ok(page) if !page.hits.is_empty() => Ok(page),
        _ => Err(refused),
    }
}

/// arXiv's page of the papers announced on the latest day (`/list/cs.AI/new`). It covers one category:
/// the first one chosen, or cs.AI, where most papers of the others are listed as well.
fn daily_list(tags: &[String], start: usize) -> Result<AiPage, String> {
    let tag = chosen(tags).first().copied().unwrap_or(AI_TAGS[0]);
    let url = format!("https://arxiv.org/list/{tag}/new?skip={start}&show=50");
    let resp = arxiv::client()
        .get(url)
        .timeout(Duration::from_secs(20))
        .send()
        .map_err(|_| "Couldn't connect to arXiv".to_string())?;
    parse_daily(&body_of(resp)?, start).ok_or_else(|| "Couldn't read the search results".to_string())
}

/// `Friday, 25 December 2026` as `2026-12-25`.
fn iso_day(text: &str) -> Option<String> {
    const MONTHS: [&str; 12] = [
        "January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
        "November", "December",
    ];
    let words: Vec<&str> = text.split_whitespace().collect();
    let at = words.iter().position(|w| MONTHS.contains(w))?;
    let month = MONTHS.iter().position(|m| *m == words[at])? + 1;
    let day: u32 = words.get(at.checked_sub(1)?)?.parse().ok()?;
    let year: u32 = words.get(at + 1)?.parse().ok()?;
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

fn parse_daily(html: &str, start: usize) -> Option<AiPage> {
    let sel = |s: &str| Selector::parse(s).expect("static selector");
    let (link, title, author, subject, summary) = (
        sel("a[title='Abstract']"),
        sel(".list-title"),
        sel(".list-authors a"),
        sel(".primary-subject"),
        sel("p.mathjax"),
    );
    let clean = |e: ElementRef| {
        let text = e.text().collect::<String>();
        text.split_whitespace().collect::<Vec<_>>().join(" ")
    };
    let page = Html::parse_document(html);
    let total: usize = page
        .select(&sel(".paging"))
        .next()
        .and_then(|e| clean(e).strip_prefix("Total of ")?.split(' ').next()?.parse().ok())?;
    let mut day = None;
    let mut revised = false;
    let mut id = None;
    let mut seen = 0;
    let mut hits = Vec::new();
    for e in page.select(&sel("h3, dt, dd")) {
        match e.value().name() {
            "h3" => {
                let text = clean(e);
                day = day.or_else(|| iso_day(&text));
                // The day's last section holds old papers that got a new version.
                revised = text.starts_with("Replacement");
            }
            "dt" => {
                seen += 1;
                id = e.select(&link).next().and_then(|a| arxiv::parse_id(a.value().attr("id")?));
            }
            _ => {
                let Some(id) = id.take().filter(|_| !revised) else { continue };
                let field = |s: &Selector| e.select(s).next().map(clean).unwrap_or_default();
                let subject = field(&subject);
                hits.push(Hit {
                    id: strip_version(&id).to_string(),
                    title: plain_words(field(&title).trim_start_matches("Title:").trim()),
                    authors: e.select(&author).map(clean).filter(|n| !n.is_empty()).collect(),
                    summary: plain_words(&field(&summary)),
                    published: day.clone().unwrap_or_default(),
                    category: subject.rsplit('(').next().unwrap_or("").trim_end_matches(')').to_string(),
                });
            }
        }
    }
    Some(AiPage {
        total: None,
        next: (!hits.is_empty() && !revised && start + seen < total).then_some(start + seen),
        hits,
        day: Some(day?),
    })
}

/// Looks several papers up by ID in one request. Unknown IDs are simply absent from the result.
pub fn lookup(ids: &[String]) -> Result<Vec<Hit>, String> {
    let ids: Vec<&str> = ids.iter().map(|i| strip_version(i)).collect();
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut url = url::Url::parse("https://export.arxiv.org/api/query").expect("static url");
    url.query_pairs_mut()
        .append_pair("id_list", &ids.join(","))
        .append_pair("max_results", &ids.len().to_string());
    fetch_page(url).map(|p| p.hits)
}

/// Keyword search with a custom page size.
pub fn search_n(input: &str, start: usize, max: usize) -> Result<Page, String> {
    let mut url = url::Url::parse("https://export.arxiv.org/api/query").expect("static url");
    if let Some(id) = arxiv::parse_id(input) {
        // The API answers 500 for versioned old-style IDs (hep-th/9901001v2), so look up the paper itself.
        url.query_pairs_mut()
            .append_pair("id_list", strip_version(&id));
    } else {
        let q = build_query(input).ok_or_else(|| "Enter a search term".to_string())?;
        url.query_pairs_mut()
            .append_pair("search_query", &q)
            .append_pair("sortBy", "relevance")
            .append_pair("start", &start.to_string())
            .append_pair("max_results", &max.to_string());
    }
    fetch_page(url)
}

fn fetch_page(url: url::Url) -> Result<Page, String> {
    fetch_page_within(url, None)
}

fn fetch_page_within(url: url::Url, limit: Option<Duration>) -> Result<Page, String> {
    let mut request = arxiv::client().get(url);
    if let Some(limit) = limit {
        request = request.timeout(limit);
    }
    let resp = request.send().map_err(|_| "Couldn't connect to arXiv".to_string())?;
    parse_feed(&body_of(resp)?)
}

fn body_of(resp: reqwest::blocking::Response) -> Result<String, String> {
    if !resp.status().is_success() {
        return Err(
            if resp.status().as_u16() == 429 || resp.status().as_u16() == 503 {
                BUSY.into()
            } else {
                format!("arXiv search failed ({})", resp.status().as_u16())
            },
        );
    }
    use std::io::Read;
    let mut body = String::new();
    resp.take(MAX_FEED)
        .read_to_string(&mut body)
        .map_err(|_| "Couldn't read the search results".to_string())?;
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_words_and_phrases() {
        assert_eq!(
            build_query("  flash attention "),
            Some("all:flash AND all:attention".into())
        );
        assert_eq!(
            build_query("\"sliding  window\" llm"),
            Some("all:\"sliding window\" AND all:llm".into())
        );
        assert_eq!(build_query("rope:(x)"), Some("all:ropex".into()));
        assert_eq!(build_query("  \"\" "), None);
    }

    #[test]
    fn ai_queries_stay_in_the_ai_categories() {
        let tags = |t: &[&str]| t.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(ai_query("", &tags(&["cs.CL"])).unwrap(), "cat:cs.CL");
        assert_eq!(ai_query("flash attention", &tags(&["cs.LG"])).unwrap(), "cat:cs.LG AND all:flash AND all:attention");
        assert_eq!(ai_query("rope", &tags(&["cs.CV", "cs.LG"])).unwrap(), "(cat:cs.LG OR cat:cs.CV) AND all:rope");
        let all = ai_query(" ", &[]).unwrap();
        assert!(all.starts_with("(cat:cs.AI OR ") && all.ends_with(" OR cat:stat.ML)"));
        // Anything that is not one of them means all of them, never another field.
        assert_eq!(ai_query("", &tags(&["math.CO"])).unwrap(), all);
        assert!(ai_query("\"\"", &[]).is_err());
    }

    #[test]
    fn reads_the_daily_list() {
        let entry = |n: u32, title: &str| {
            format!(
                r#"<dt><a name='item{n}'>[{n}]</a> <a href ="/abs/2612.0000{n}" title="Abstract" id="2612.0000{n}"> arXiv:2612.0000{n} </a></dt>
<dd><div class='meta'><div class='list-title mathjax'><span class='descriptor'>Title:</span>
  {title}
</div><div class='list-authors'><a href="x">Ada Lovelace</a>, <a href="y">Alan Turing</a></div>
<div class='list-subjects'><span class='descriptor'>Subjects:</span> <span class="primary-subject">Machine Learning (cs.LG)</span>; Robotics (cs.RO)</div>
<p class='mathjax'> The abstract
  &amp; more. </p></div></dd>"#
            )
        };
        let html = format!(
            "<h3>Showing new listings for Friday, 25 December 2026</h3><div class='paging'>Total of 9 entries : <span>1-3</span></div>\
<dl id='articles'><h3>New submissions (showing 1 of 1 entries)</h3>{}<h3>Cross submissions (showing 1 of 1 entries)</h3>{}{}</dl>",
            entry(1, "First: a Study"),
            entry(2, "Second"),
            "<h3>Replacement submissions (showing first 1 of 7 entries)</h3>".to_string() + &entry(3, "Old"),
        );
        let p = parse_daily(&html, 0).unwrap();
        assert_eq!(p.day.as_deref(), Some("2026-12-25"));
        assert_eq!(p.hits.iter().map(|h| h.title.as_str()).collect::<Vec<_>>(), ["First: a Study", "Second"]);
        assert_eq!(
            p.hits[0],
            Hit {
                id: "2612.00001".into(),
                title: "First: a Study".into(),
                authors: vec!["Ada Lovelace".into(), "Alan Turing".into()],
                summary: "The abstract & more.".into(),
                published: "2026-12-25".into(),
                category: "cs.LG".into(),
            }
        );
        // Only revised papers follow.
        assert_eq!(p.next, None);
        let first = html.split("<h3>Replacement").next().unwrap();
        assert_eq!(parse_daily(first, 4).unwrap().next, Some(6));
        assert!(parse_daily("<html>Rate exceeded.</html>", 0).is_none());
    }

    /// Reads arXiv itself: `cargo test --lib live_ai_papers -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn live_ai_papers() {
        let p = daily_list(&["cs.CL".to_string()], 0).unwrap();
        println!("daily {:?} {} next {:?} {:?}", p.day, p.hits.len(), p.next, p.hits[0]);
        assert!(p.hits.iter().all(|h| !h.title.is_empty() && !h.summary.is_empty() && !h.authors.is_empty()));
        for (q, tags) in [("", vec![]), ("", vec!["cs.RO".to_string(), "cs.CL".to_string()]), ("flash attention", vec!["cs.LG".to_string()])] {
            let t = std::time::Instant::now();
            match ai_papers(q, &tags, true, 0, false) {
                Ok(p) => println!("{q:?} {:?}: day {:?} total {:?} next {:?} {:?}", t.elapsed(), p.day, p.total, p.next, p.hits.iter().map(|h| (&h.published, &h.category, &h.title)).take(4).collect::<Vec<_>>()),
                Err(e) => println!("{q:?} {:?}: {e}", t.elapsed()),
            }
        }
    }

    #[test]
    fn versions() {
        assert_eq!(strip_version("2512.10411v5"), "2512.10411");
        assert_eq!(strip_version("hep-th/9901001v3"), "hep-th/9901001");
        assert_eq!(strip_version("1706.03762"), "1706.03762");
    }

    #[test]
    fn parses_atom_feed() {
        let xml = r#"<?xml version='1.0' encoding='UTF-8'?>
<feed xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/" xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">
  <opensearch:itemsPerPage>2</opensearch:itemsPerPage>
  <opensearch:totalResults>132</opensearch:totalResults>
  <opensearch:startIndex>20</opensearch:startIndex>
  <entry>
    <id>http://arxiv.org/abs/2512.10411v5</id>
    <title>SWAA: Sliding Window
      Attention Adaptation</title>
    <summary>  The quadratic
  complexity. </summary>
    <published>2025-12-11T08:00:00Z</published>
    <arxiv:primary_category term="cs.CL"/>
    <author><name>Ada Lovelace</name></author>
    <author><name>Alan Turing</name></author>
  </entry>
  <entry>
    <id>http://arxiv.org/abs/hep-th/9901001v3</id>
    <title>String Junctions</title>
    <published>1999-01-01T01:01:10Z</published>
    <author><name>Yosuke Imamura</name></author>
  </entry>
</feed>"#;
        let p = parse_feed(xml).unwrap();
        assert_eq!((p.total, p.start, p.hits.len()), (132, 20, 2));
        assert_eq!(
            p.hits[0],
            Hit {
                id: "2512.10411".into(),
                title: "SWAA: Sliding Window Attention Adaptation".into(),
                authors: vec!["Ada Lovelace".into(), "Alan Turing".into()],
                summary: "The quadratic complexity.".into(),
                published: "2025-12-11".into(),
                category: "cs.CL".into(),
            }
        );
        assert_eq!(p.hits[1].id, "hep-th/9901001");
        assert_eq!(p.hits[1].category, "");
    }
}
