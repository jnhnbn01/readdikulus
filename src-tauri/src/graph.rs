//! Full-Library Citation & Lineage Graph Engine (Local + Zotero + OpenAlex Batch API + Cache).
//!
//! Combines locally downloaded papers with the entire Zotero library, resolves inter-paper
//! citations via BOTH local `References` parsing and OpenAlex batch `referenced_works` lookup
//! (cached permanently in `<app_data>/citation_cache.json`), classifies each paper into an AI
//! research subfield, tracks unindexed/unresolved papers for later selective re-sync, and
//! supports persistent user manual edges & subfield overrides (`citation_overrides.json`).

use crate::arxiv;
use crate::lang::Lang;
use crate::library::Library;
use crate::llm;
use crate::model::Block;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const OPENALEX_WORKS: &str = "https://api.openalex.org/works";
const MAX_BODY: u64 = 6 * 1024 * 1024;
const BATCH_SIZE: usize = 25;
const MAX_TITLE_LOOKUPS_PER_SYNC: usize = 40;
const PARALLEL_WORKERS: usize = 4;
const CACHE_VERSION: u8 = 3;
const MIN_TITLE_LEN: usize = 4;
/// Not-found OpenAlex lookups are retried after this long (new preprints get indexed late).
const NOT_FOUND_TTL: u64 = 21 * 86_400;
/// Found records with no `referenced_works` yet are refreshed after this long.
const EMPTY_REFS_TTL: u64 = 14 * 86_400;
/// Unmapped `referenced_works` resolved per sync (50 per request) to bridge preprint/published editions.
const REFMETA_BATCHES_PER_SYNC: usize = 8;
const LOCAL_REFS_VERSION: u8 = 2;
/// Wall-clock budget for reading references out of Zotero's local PDFs during one sync call.
const LOCAL_PDF_BUDGET: Duration = Duration::from_secs(8);
const LOCAL_PDF_MAX_BYTES: u64 = 60 * 1024 * 1024;
/// Vault account holding the user's optional OpenAlex API key.
pub const OPENALEX_KEY_ACCOUNT: &str = "openalex_api_key";

/// Set once OpenAlex answers 429 / budget exhausted during a sync, so the rest of that sync stops
/// hammering the API and the UI can explain why links are missing.
static REMOTE_BLOCKED: AtomicBool = AtomicBool::new(false);
static REMOTE_OK: AtomicUsize = AtomicUsize::new(0);
static REMOTE_FAIL: AtomicUsize = AtomicUsize::new(0);

fn openalex_key() -> Option<String> {
    crate::keychain::get_secret(OPENALEX_KEY_ACCOUNT)
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
}

pub fn openalex_key_set() -> bool {
    openalex_key().is_some()
}

pub fn set_openalex_key(key: &str) -> Result<(), String> {
    let k = key.trim();
    if k.is_empty() {
        let _ = crate::keychain::delete_secret(OPENALEX_KEY_ACCOUNT);
        return Ok(());
    }
    if k.len() > 200 || k.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("That doesn't look like an OpenAlex API key".into());
    }
    crate::keychain::set_secret(OPENALEX_KEY_ACCOUNT, k)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroGraphSeed {
    pub key: String,
    pub title: String,
    #[serde(default)]
    pub short_title: String,
    #[serde(default)]
    pub year: String,
    #[serde(default)]
    pub doi: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub arxiv_id: Option<String>,
    #[serde(default)]
    pub collections: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    /// PDF attachment key, so references can be read from Zotero's local `storage/` offline.
    #[serde(default)]
    pub attachment_key: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub id: String,
    pub title: String,
    pub short_title: String,
    pub year: Option<i32>,
    pub arxiv_id: Option<String>,
    pub doi: Option<String>,
    pub zotero_key: Option<String>,
    pub collections: Vec<String>,
    pub downloaded: bool,
    /// `"llm"` | `"vision"` | `"3d"` | `"generative"` | `"rl_agent"` | `"efficiency"` | `"theory"` | `"audio_sci"` | `"other"`
    pub subfield: String,
    /// OpenAlex fine-grained topics (primary_topic first, up to 5)
    pub topics: Vec<String>,
    /// OpenAlex 252-level subfield display name (e.g. "Computer Vision and Pattern Recognition")
    pub oa_subfield: Option<String>,
    /// `"indexed"` | `"unindexed"` | `"manual"`
    pub index_status: String,
    /// `"not_checked"` | `"no_id"` | `"not_in_openalex"` | `""`
    pub index_note: String,
    pub in_degree: usize,
    pub out_degree: usize,
    /// `"foundation"` | `"bridge"` | `"frontier"` | `"isolated"`
    pub role: String,
    /// True when the subfield came from citation neighbours because the text gave no clear signal.
    pub subfield_inferred: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    /// Citing paper id
    pub source: String,
    /// Cited paper id
    pub target: String,
    /// `"local"` | `"openalex"` | `"manual"`
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CitationGraph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    pub uncached_count: usize,
    pub indexed_count: usize,
    pub unindexed_count: usize,
    /// Topic-similarity links for papers with no citation link in this view (never citations).
    pub related: Vec<GraphEdge>,
    /// `""` (no sync this call) | `"ok"` | `"rate_limited"` | `"offline"`
    pub remote_status: String,
    pub remote_key_set: bool,
    /// Zotero local PDFs whose references haven't been read yet.
    pub local_pending: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct CachedWork {
    #[serde(default)]
    openalex_id: Option<String>,
    /// Alternate OpenAlex IDs for the same paper (e.g. arXiv preprint + CVPR/NeurIPS published record)
    /// so citation edges match regardless of which edition a citing paper referenced.
    #[serde(default)]
    alt_openalex_ids: Vec<String>,
    #[serde(default)]
    referenced_works: Vec<String>,
    #[serde(default)]
    year: Option<i32>,
    #[serde(default)]
    cited_by_count: u64,
    #[serde(default)]
    topics: Vec<String>,
    #[serde(default)]
    oa_subfield: Option<String>,
    #[serde(default)]
    found: bool,
    #[serde(default)]
    checked_at: u64,
    #[serde(default)]
    cache_version: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct CitationOverrides {
    #[serde(default)]
    manual_edges: Vec<(String, String)>,
    #[serde(default)]
    subfield_overrides: HashMap<String, String>,
}

/// Cached extracted reference payload for a downloaded local document so subsequent graph loads
/// avoid re-reading and re-parsing multi-megabyte `doc.json` files from disk.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct CachedLocalRefs {
    #[serde(default)]
    doc_bytes: u64,
    #[serde(default)]
    has_refs: bool,
    #[serde(default)]
    arxiv_ids: Vec<String>,
    #[serde(default)]
    dois: Vec<String>,
    #[serde(default)]
    ref_norm: String,
    /// Normalized individual reference entries (or 3-line windows for plain PDF text).
    #[serde(default)]
    entries: Vec<String>,
    /// Normalized abstract / opening text, used for subfield classification.
    #[serde(default)]
    abstract_norm: String,
    #[serde(default)]
    version: u8,
}

/// Title / DOI / arXiv of an OpenAlex work that a library paper cites, so a citation to the other
/// edition (preprint vs published) still links to the paper in the library.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct RefMeta {
    #[serde(default)]
    doi: Option<String>,
    #[serde(default)]
    arxiv: Option<String>,
    #[serde(default)]
    title: String,
}

struct UnifiedPaper {
    id: String,
    local_doc_id: Option<String>,
    title: String,
    short_title: String,
    year: Option<i32>,
    arxiv_id: Option<String>,
    doi: Option<String>,
    zotero_key: Option<String>,
    collections: Vec<String>,
    tags: Vec<String>,
    downloaded: bool,
    attachment_key: Option<String>,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn arxiv_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\b(\d{4}\.\d{4,5})(?:v\d+)?\b").unwrap())
}

fn doi_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\b(10\.\d{4,9}/[^\s,;)}\]]+)").unwrap())
}

fn year_from_arxiv(id: &str) -> Option<i32> {
    let digits = id.get(..2)?;
    let yy: i32 = digits.parse().ok()?;
    Some(if yy >= 90 { 1900 + yy } else { 2000 + yy })
}

fn parse_year_str(s: &str) -> Option<i32> {
    let digits: String = s.chars().filter(|c| c.is_ascii_digit()).take(4).collect();
    if digits.len() == 4 {
        digits.parse::<i32>().ok().filter(|&y| (1950..=2035).contains(&y))
    } else {
        None
    }
}

fn normalize_doi(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_start_matches("https://doi.org/")
        .trim_start_matches("http://doi.org/")
        .trim_start_matches("https://dx.doi.org/")
        .trim_start_matches("http://dx.doi.org/")
        .trim_start_matches("doi:")
        .trim_start_matches("DOI:")
        .trim();
    // Extract the first strictly valid DOI token so spaces, commas, pipes, or notes never break OpenAlex batches
    let m = doi_re().find(trimmed)?;
    let clean = m
        .as_str()
        .trim_end_matches(|c: char| matches!(c, '.' | ',' | ';' | ')' | ']' | '}' | '"' | '\''))
        .to_lowercase();
    if clean.starts_with("10.")
        && clean.contains('/')
        && !clean.contains('|')
        && !clean.contains(',')
        && !clean.chars().any(|c| c.is_whitespace())
    {
        Some(clean)
    } else {
        None
    }
}

/// Extracts an arXiv ID from a canonical arXiv DOI (`10.48550/arxiv.2308.04079`).
fn arxiv_from_doi(doi: &str) -> Option<String> {
    let rest = doi
        .to_lowercase()
        .strip_prefix("10.48550/arxiv.")
        .map(str::to_string)?;
    let stripped = strip_version(rest.trim());
    if !stripped.is_empty() {
        Some(stripped)
    } else {
        None
    }
}

fn normalize_title(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_version(id: &str) -> String {
    if let Some(pos) = id.rfind('v') {
        if id[pos + 1..].chars().all(|c| c.is_ascii_digit()) && !id[pos + 1..].is_empty() {
            return id[..pos].to_string();
        }
    }
    id.to_string()
}

fn cache_path(app_data: &Path) -> PathBuf {
    app_data.join("citation_cache.json")
}

fn overrides_path(app_data: &Path) -> PathBuf {
    app_data.join("citation_overrides.json")
}

fn refmeta_path(app_data: &Path) -> PathBuf {
    app_data.join("openalex_refmeta.json")
}

fn load_refmeta(app_data: &Path) -> HashMap<String, RefMeta> {
    std::fs::read(refmeta_path(app_data))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_refmeta(app_data: &Path, map: &HashMap<String, RefMeta>) {
    let path = refmeta_path(app_data);
    if let Ok(bytes) = serde_json::to_vec(map) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, &bytes).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        }
    }
}

/// Lowercase ASCII letters and digits only: survives hyphenated line breaks ("Trans- formers"),
/// odd spacing and punctuation differences between a title and how a bibliography prints it.
fn squash(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn local_refs_cache_path(app_data: &Path) -> PathBuf {
    app_data.join("local_refs_cache.json")
}

fn load_local_refs_cache(app_data: &Path) -> HashMap<String, CachedLocalRefs> {
    std::fs::read(local_refs_cache_path(app_data))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_local_refs_cache(app_data: &Path, cache: &HashMap<String, CachedLocalRefs>) {
    let path = local_refs_cache_path(app_data);
    if let Ok(bytes) = serde_json::to_vec(cache) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, &bytes).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        }
    }
}

/// Reads the references of a saved paper into `cache`, unless it has them as they are now. Returns whether it changed.
fn read_local_refs(lib: &Library, id: &str, cache: &mut HashMap<String, CachedLocalRefs>) -> bool {
    // Docs live at `<root>/<id>.doc.json` (see `Library::path`).
    let doc_bytes = std::fs::metadata(lib.root().join(format!("{id}.doc.json"))).map(|m| m.len()).unwrap_or(0);
    if cache.get(id).is_some_and(|e| e.doc_bytes == doc_bytes && doc_bytes > 0 && e.version >= LOCAL_REFS_VERSION) {
        return false;
    }
    let Ok(doc) = lib.doc(id) else { return false };
    cache.insert(id.to_string(), finalize_refs(refs_from_doc(&doc), doc_bytes));
    true
}

/// A paper here that cites another one, or is cited by it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Neighbour {
    pub doc_id: String,
    /// The paper that was asked about cites this one; otherwise this one cites it.
    pub cited: bool,
}

/// Which of `others` the paper cites or is cited by, told from the reference lists of the papers here. Asks nobody.
pub fn neighbours(app_data: &Path, lib: &Library, doc_id: &str, others: &HashSet<String>) -> Vec<Neighbour> {
    let metas: Vec<crate::library::Meta> = lib.list().into_iter().filter(|m| m.id == doc_id || others.contains(&m.id)).collect();
    if metas.len() < 2 || !metas.iter().any(|m| m.id == doc_id) {
        return Vec::new();
    }
    let mut cache = load_local_refs_cache(app_data);
    let changed = metas.iter().fold(false, |changed, m| read_local_refs(lib, &m.id, &mut cache) || changed);
    if changed {
        save_local_refs_cache(app_data, &cache);
    }
    let arxiv_of = |m: &crate::library::Meta| crate::arxiv::parse_id(m.id.strip_prefix("arxiv-").unwrap_or(&m.source)).map(|a| strip_version(&a).to_lowercase());
    let keys: Vec<TitleKey> = metas.iter().filter_map(|m| make_title_key(&m.id, &m.title)).collect();
    let mut prefixes: HashMap<&[u8], Vec<usize>> = HashMap::new();
    for (k, key) in keys.iter().enumerate().filter(|(_, key)| key.squash.len() >= 20) {
        prefixes.entry(&key.squash.as_bytes()[..10]).or_default().push(k);
    }
    let cited_by = |id: &str| -> HashSet<String> {
        let Some(entry) = cache.get(id) else { return HashSet::new() };
        let mut out: HashSet<String> = match_titles_in_refs(entry, &keys, &prefixes).into_iter().map(|k| keys[k].id.clone()).collect();
        out.extend(metas.iter().filter(|m| arxiv_of(m).is_some_and(|a| entry.arxiv_ids.contains(&a))).map(|m| m.id.clone()));
        out
    };
    let cites = cited_by(doc_id);
    metas
        .iter()
        .filter(|m| m.id != doc_id)
        .filter_map(|m| {
            let cited = cites.contains(&m.id);
            (cited || cited_by(&m.id).contains(doc_id)).then(|| Neighbour { doc_id: m.id.clone(), cited })
        })
        .collect()
}

fn load_cache(app_data: &Path) -> HashMap<String, CachedWork> {
    std::fs::read(cache_path(app_data))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_cache(app_data: &Path, cache: &HashMap<String, CachedWork>) {
    let path = cache_path(app_data);
    if let Ok(bytes) = serde_json::to_vec_pretty(cache) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, &bytes).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        }
    }
}

fn load_overrides(app_data: &Path) -> CitationOverrides {
    std::fs::read(overrides_path(app_data))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_overrides(app_data: &Path, ov: &CitationOverrides) -> Result<(), String> {
    let path = overrides_path(app_data);
    let bytes = serde_json::to_vec_pretty(ov)
        .map_err(|_| "Couldn't serialize graph overrides".to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &bytes).map_err(|_| "Couldn't write graph overrides".to_string())?;
    std::fs::rename(&tmp, &path).map_err(|_| "Couldn't save graph overrides".to_string())
}

pub fn add_manual_edge(app_data: &Path, source: &str, target: &str) -> Result<(), String> {
    if source.trim().is_empty() || target.trim().is_empty() || source == target {
        return Err("Select two different papers to link".into());
    }
    let mut ov = load_overrides(app_data);
    let pair = (source.to_string(), target.to_string());
    if !ov.manual_edges.contains(&pair) {
        ov.manual_edges.push(pair);
    }
    save_overrides(app_data, &ov)
}

pub fn remove_manual_edge(app_data: &Path, source: &str, target: &str) -> Result<(), String> {
    let mut ov = load_overrides(app_data);
    ov.manual_edges
        .retain(|(s, t)| !(s == source && t == target));
    save_overrides(app_data, &ov)
}

pub fn set_subfield_override(app_data: &Path, paper_id: &str, subfield: &str) -> Result<(), String> {
    let mut ov = load_overrides(app_data);
    if subfield.trim().is_empty() || subfield == "auto" {
        ov.subfield_overrides.remove(paper_id);
    } else {
        ov.subfield_overrides
            .insert(paper_id.to_string(), subfield.trim().to_string());
    }
    save_overrides(app_data, &ov)
}

/// Canonical cache key for a paper (prefers DOI, then arXiv ID, then doc ID).
fn lookup_key(p: &UnifiedPaper) -> String {
    if let Some(ref d) = p.doi {
        return format!("doi:{d}");
    }
    if let Some(ref a) = p.arxiv_id {
        return format!("arxiv:{}", a.to_lowercase());
    }
    format!("id:{}", p.id)
}

/// Canonical DOI usable in OpenAlex `filter=doi:...` (uses arXiv's official `10.48550/arxiv.<id>`).
fn openalex_query_doi(p: &UnifiedPaper) -> Option<String> {
    if let Some(ref d) = p.doi {
        return Some(d.clone());
    }
    if let Some(ref a) = p.arxiv_id {
        if a.chars().next().is_some_and(|c| c.is_ascii_digit()) {
            return Some(format!("10.48550/arxiv.{}", a.to_lowercase()));
        }
    }
    None
}

fn http() -> reqwest::blocking::Client {
    let mut headers = reqwest::header::HeaderMap::new();
    if let Some(key) = openalex_key() {
        if let Ok(v) = reqwest::header::HeaderValue::from_str(&format!("Bearer {key}")) {
            headers.insert(reqwest::header::AUTHORIZATION, v);
        }
    }
    reqwest::blocking::Client::builder()
        .default_headers(headers)
        .user_agent(concat!(
            "Readdikulus/",
            env!("CARGO_PKG_VERSION"),
            " (mailto:readdikulus@local)"
        ))
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(12))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()
        .expect("static client")
}

enum FetchOutcome {
    Ok(serde_json::Value),
    BadRequest,
    Retryable,
}

fn get_json(client: &reqwest::blocking::Client, url: &str) -> FetchOutcome {
    for attempt in 0..2 {
        if REMOTE_BLOCKED.load(Ordering::Relaxed) {
            return FetchOutcome::Retryable;
        }
        let resp = match client.get(url).send() {
            Ok(r) => r,
            Err(_) => {
                if attempt == 0 {
                    std::thread::sleep(Duration::from_millis(250));
                    continue;
                }
                REMOTE_FAIL.fetch_add(1, Ordering::Relaxed);
                return FetchOutcome::Retryable;
            }
        };
        let status = resp.status();
        if status.is_success() {
            let mut body = Vec::new();
            if resp.take(MAX_BODY).read_to_end(&mut body).is_err() {
                REMOTE_FAIL.fetch_add(1, Ordering::Relaxed);
                return FetchOutcome::Retryable;
            }
            return match serde_json::from_slice(&body) {
                Ok(v) => {
                    REMOTE_OK.fetch_add(1, Ordering::Relaxed);
                    FetchOutcome::Ok(v)
                }
                Err(_) => FetchOutcome::Retryable,
            };
        }
        if status.as_u16() == 429 {
            // OpenAlex now meters key-less use per IP; an exhausted daily budget won't recover by
            // retrying, so stop this sync instead of burning requests.
            let mut body = Vec::new();
            let _ = resp.take(4096).read_to_end(&mut body);
            let text = String::from_utf8_lossy(&body).to_ascii_lowercase();
            if attempt == 1 || text.contains("budget") || text.contains("api key") {
                REMOTE_BLOCKED.store(true, Ordering::Relaxed);
                return FetchOutcome::Retryable;
            }
            std::thread::sleep(Duration::from_millis(900));
            continue;
        }
        if status.is_server_error() {
            if attempt == 0 {
                std::thread::sleep(Duration::from_millis(380));
                continue;
            }
            REMOTE_FAIL.fetch_add(1, Ordering::Relaxed);
            return FetchOutcome::Retryable;
        }
        return FetchOutcome::BadRequest;
    }
    FetchOutcome::Retryable
}

fn parse_openalex_work(v: &serde_json::Value) -> CachedWork {
    let openalex_id = v.get("id").and_then(|x| x.as_str()).map(String::from);
    let referenced_works = v
        .get("referenced_works")
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    let year = v
        .get("publication_year")
        .and_then(|x| x.as_i64())
        .map(|y| y as i32);
    let cited_by_count = v
        .get("cited_by_count")
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let mut topics = Vec::new();
    if let Some(pt) = v
        .get("primary_topic")
        .and_then(|t| t.get("display_name"))
        .and_then(|s| s.as_str())
    {
        topics.push(pt.to_string());
    }
    if let Some(arr) = v.get("topics").and_then(|t| t.as_array()) {
        for t in arr.iter().take(4) {
            if let Some(name) = t.get("display_name").and_then(|s| s.as_str()) {
                if !topics.iter().any(|x| x == name) {
                    topics.push(name.to_string());
                }
            }
        }
    }
    let oa_subfield = v
        .get("primary_topic")
        .and_then(|t| t.get("subfield"))
        .and_then(|sf| sf.get("display_name"))
        .and_then(|s| s.as_str())
        .map(String::from);
    CachedWork {
        openalex_id,
        alt_openalex_ids: Vec::new(),
        referenced_works,
        year,
        cited_by_count,
        topics,
        oa_subfield,
        found: true,
        checked_at: now_secs(),
        cache_version: CACHE_VERSION,
    }
}

/// Merges two OpenAlex records for the same paper (e.g. arXiv preprint + CVPR published edition)
/// so ALL OpenAlex IDs and ALL `referenced_works` are combined without losing any citation edges.
fn merge_cached_works(mut primary: CachedWork, mut secondary: CachedWork) -> CachedWork {
    if secondary.cited_by_count > primary.cited_by_count
        || (primary.referenced_works.is_empty() && !secondary.referenced_works.is_empty())
    {
        std::mem::swap(&mut primary, &mut secondary);
    }
    if let Some(sid) = secondary.openalex_id {
        if primary.openalex_id.as_deref() != Some(sid.as_str())
            && !primary.alt_openalex_ids.contains(&sid)
        {
            primary.alt_openalex_ids.push(sid);
        }
    }
    for aid in secondary.alt_openalex_ids {
        if primary.openalex_id.as_deref() != Some(aid.as_str())
            && !primary.alt_openalex_ids.contains(&aid)
        {
            primary.alt_openalex_ids.push(aid);
        }
    }
    if !secondary.referenced_works.is_empty() {
        let mut seen: HashSet<String> = primary.referenced_works.iter().cloned().collect();
        for rw in secondary.referenced_works {
            if seen.insert(rw.clone()) {
                primary.referenced_works.push(rw);
            }
        }
    }
    if primary.year.is_none() {
        primary.year = secondary.year;
    }
    for t in secondary.topics {
        if !primary.topics.contains(&t) {
            primary.topics.push(t);
        }
    }
    if primary.oa_subfield.is_none() {
        primary.oa_subfield = secondary.oa_subfield;
    }
    primary.cited_by_count = primary.cited_by_count.max(secondary.cited_by_count);
    primary.checked_at = primary.checked_at.max(secondary.checked_at);
    primary.found = primary.found || secondary.found;
    primary.cache_version = CACHE_VERSION;
    primary
}

/// Robust title matcher that handles subtitle/venue variations, hyphens ("GPT-4", "Pre-Training"),
/// short iconic titles ("DINOv2", "SAM 2"), and stop-words.
fn titles_match(a: &str, b: &str) -> bool {
    let na = normalize_title(a);
    let nb = normalize_title(b);
    if na.is_empty() || nb.is_empty() {
        return false;
    }
    if na == nb {
        return true;
    }
    if na.len() >= 14 && nb.len() >= 14 && (na.contains(&nb) || nb.contains(&na)) {
        return true;
    }
    // Check main title before colon (e.g. "GPT-4 Technical Report" vs "GPT-4 Technical Report: ...")
    let main_a = normalize_title(a.split(':').next().unwrap_or(a));
    let main_b = normalize_title(b.split(':').next().unwrap_or(b));
    if main_a.len() >= 10 && main_a == main_b {
        return true;
    }

    fn tokenize(s: &str) -> HashSet<&str> {
        s.split_whitespace()
            .filter(|w| {
                !matches!(
                    *w,
                    "the" | "a" | "an" | "of" | "in" | "on" | "for" | "to" | "by" | "and" | "or"
                        | "with" | "from" | "via" | "is" | "are" | "as" | "at" | "into" | "its"
                ) && (w.len() >= 2 || w.chars().all(|c| c.is_ascii_digit()))
            })
            .collect()
    }
    let sa = tokenize(&na);
    let sb = tokenize(&nb);
    if sa.is_empty() || sb.is_empty() {
        return false;
    }
    let inter = sa.intersection(&sb).count();
    let union = sa.union(&sb).count();
    let min_len = sa.len().min(sb.len());
    let jaccard = inter as f64 / union as f64;
    let containment = inter as f64 / min_len as f64;
    jaccard >= 0.70 || (containment >= 0.85 && inter >= 2 && min_len >= 2)
}

/// Extracts any arXiv ID mentioned inside OpenAlex work's `locations` or `ids`.
fn openalex_work_arxiv_ids(w: &serde_json::Value) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(d) = w.get("doi").and_then(|x| x.as_str()).and_then(normalize_doi) {
        if let Some(a) = arxiv_from_doi(&d) {
            out.push(a);
        }
    }
    if let Some(locs) = w.get("locations").and_then(|x| x.as_array()) {
        for loc in locs {
            for field in ["landing_page_url", "pdf_url"] {
                if let Some(u) = loc.get(field).and_then(|x| x.as_str()) {
                    if let Some(a) = arxiv::parse_id(u) {
                        let clean = strip_version(&a).to_lowercase();
                        if !out.contains(&clean) {
                            out.push(clean);
                        }
                    }
                }
            }
        }
    }
    out
}

/// Returns true if a cached entry is stale (from v1 failed/empty lookup) and should be refreshed.
fn cache_needs_refresh(cw: Option<&CachedWork>) -> bool {
    match cw {
        None => true,
        Some(c) if c.cache_version < CACHE_VERSION && (!c.found || c.referenced_works.is_empty()) => true,
        Some(c) if !c.found && now_secs().saturating_sub(c.checked_at) > NOT_FOUND_TTL => true,
        Some(c)
            if c.found
                && c.referenced_works.is_empty()
                && now_secs().saturating_sub(c.checked_at) > EMPTY_REFS_TTL =>
        {
            true
        }
        _ => false,
    }
}

const OA_SELECT: &str = "id,doi,ids,title,publication_year,cited_by_count,referenced_works,primary_topic,topics,locations";

/// Fetches a single OpenAlex work by title using 3 progressive strategies:
/// 1. `filter=display_name.search:` sorted by `cited_by_count:desc` (hits GPT-1/2/3/4, Transformer, ResNet at #1!)
/// 2. `filter=title.search:` sorted by relevance (hits brand-new 2025/2026 preprints with 0 citations!)
/// 3. `?search=` broad fallback (catches punctuation/hyphen/formatting edge cases!)
/// Merges all matching editions (arXiv + conference) into one `CachedWork`.
fn lookup_by_title(client: &reqwest::blocking::Client, title: &str) -> Result<Option<CachedWork>, ()> {
    // Strip brackets like "[arXiv:2303.08774]" and replace hyphens/punctuation with spaces so
    // OpenAlex's ElasticSearch filter never trips on "GPT-4" or "Pre-Training".
    let clean_title: String = title
        .chars()
        .map(|c| if c.is_alphanumeric() || c == ' ' { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if clean_title.len() < MIN_TITLE_LEN {
        return Ok(None);
    }

    let encoded: String = url::form_urlencoded::byte_serialize(clean_title.as_bytes()).collect();
    let urls = [
        format!("{OPENALEX_WORKS}?filter=display_name.search:{encoded}&sort=cited_by_count:desc&per-page=10&select={OA_SELECT}"),
        format!("{OPENALEX_WORKS}?filter=title.search:{encoded}&per-page=10&select={OA_SELECT}"),
        format!("{OPENALEX_WORKS}?search={encoded}&per-page=10&select={OA_SELECT}"),
    ];

    let mut merged: Option<CachedWork> = None;
    let mut had_success = false;

    for (idx, url) in urls.iter().enumerate() {
        match get_json(client, url) {
            FetchOutcome::Ok(json) => {
                had_success = true;
                if let Some(results) = json.get("results").and_then(|x| x.as_array()) {
                    for w in results {
                        let wt = w.get("title").and_then(|x| x.as_str()).unwrap_or("");
                        if titles_match(wt, title) {
                            let parsed = parse_openalex_work(w);
                            merged = Some(match merged {
                                Some(acc) => merge_cached_works(acc, parsed),
                                None => parsed,
                            });
                        }
                    }
                }
                // Stop early as soon as we found a solid match with referenced_works!
                if merged
                    .as_ref()
                    .is_some_and(|m| !m.referenced_works.is_empty() || idx >= 1)
                {
                    break;
                }
            }
            FetchOutcome::BadRequest => {
                continue;
            }
            FetchOutcome::Retryable => {
                if idx == urls.len() - 1 && !had_success {
                    return Err(());
                }
            }
        }
    }

    if !had_success {
        return Err(());
    }
    Ok(merged)
}

/// Fetches uncached (or explicitly retried) works from OpenAlex using:
/// 1. Parallel 25-item URL-encoded DOI batches (matching DOI, arXiv landing URL, and fuzzy title)
/// 2. Parallel 4-worker `title.search` lookup for papers without DOI match OR arXiv-only records
///    missing `referenced_works` (merging conference + arXiv OpenAlex IDs).
fn sync_openalex(
    papers: &[UnifiedPaper],
    cache: &mut HashMap<String, CachedWork>,
    retry_set: &HashSet<String>,
) {
    struct DoiJob {
        key: String,
        qdoi: String,
        title: String,
        arxiv_id: Option<String>,
    }
    struct TitleJob {
        key: String,
        title: String,
    }

    let mut need_doi: Vec<DoiJob> = Vec::new();
    let mut need_title: Vec<TitleJob> = Vec::new();

    for p in papers {
        let key = lookup_key(p);
        let force = retry_set.contains(&p.id);
        if !force && !cache_needs_refresh(cache.get(&key)) {
            continue;
        }
        if let Some(qdoi) = openalex_query_doi(p) {
            need_doi.push(DoiJob {
                key,
                qdoi,
                title: p.title.clone(),
                arxiv_id: p.arxiv_id.clone(),
            });
        } else if normalize_title(&p.title).len() >= MIN_TITLE_LEN {
            need_title.push(TitleJob {
                key,
                title: p.title.clone(),
            });
        }
    }

    if need_doi.is_empty() && need_title.is_empty() {
        return;
    }

    let client = http();
    let mut title_fallback: Vec<TitleJob> = Vec::new();
    let mut seen_title_keys: HashSet<String> = need_title.iter().map(|t| t.key.clone()).collect();

    // Stage 1: Parallel DOI batches (up to 4 concurrent requests, 25 DOIs each)
    let doi_chunks: Vec<&[DoiJob]> = need_doi.chunks(BATCH_SIZE).collect();
    for wave in doi_chunks.chunks(PARALLEL_WORKERS) {
        let wave_results: Vec<(&[DoiJob], FetchOutcome)> = std::thread::scope(|s| {
            let handles: Vec<_> = wave
                .iter()
                .map(|chunk| {
                    let c = &client;
                    s.spawn(move || {
                        let raw_filter = chunk
                            .iter()
                            .map(|j| format!("https://doi.org/{}", j.qdoi))
                            .collect::<Vec<_>>()
                            .join("|");
                        let encoded_filter: String =
                            url::form_urlencoded::byte_serialize(raw_filter.as_bytes()).collect();
                        let url = format!(
                            "{OPENALEX_WORKS}?filter=doi:{encoded_filter}&per-page=100&select={OA_SELECT}"
                        );
                        (*chunk, get_json(c, &url))
                    })
                })
                .collect();
            handles.into_iter().filter_map(|h| h.join().ok()).collect()
        });

        for (chunk, outcome) in wave_results {
            let mut matched_keys: HashSet<String> = HashSet::new();
            let mut batch_failed_transient = false;

            match outcome {
                FetchOutcome::Ok(json) => {
                    if let Some(results) = json.get("results").and_then(|x| x.as_array()) {
                        let mut by_doi: HashMap<String, Vec<&serde_json::Value>> = HashMap::new();
                        let mut by_arxiv: HashMap<String, Vec<&serde_json::Value>> = HashMap::new();
                        for w in results {
                            if let Some(d) = w
                                .get("doi")
                                .and_then(|x| x.as_str())
                                .and_then(normalize_doi)
                            {
                                by_doi.entry(d).or_default().push(w);
                            }
                            for aid in openalex_work_arxiv_ids(w) {
                                by_arxiv.entry(aid).or_default().push(w);
                            }
                        }

                        for job in chunk {
                            let mut combined: Option<CachedWork> = None;
                            if let Some(list) = by_doi.get(&job.qdoi) {
                                for w in list {
                                    let pw = parse_openalex_work(w);
                                    combined = Some(match combined {
                                        Some(acc) => merge_cached_works(acc, pw),
                                        None => pw,
                                    });
                                }
                            }
                            if let Some(ref aid) = job.arxiv_id {
                                if let Some(list) = by_arxiv.get(&aid.to_lowercase()) {
                                    for w in list {
                                        let pw = parse_openalex_work(w);
                                        combined = Some(match combined {
                                            Some(acc) => merge_cached_works(acc, pw),
                                            None => pw,
                                        });
                                    }
                                }
                            }
                            if combined.is_none() {
                                for w in results {
                                    let wt = w.get("title").and_then(|x| x.as_str()).unwrap_or("");
                                    if titles_match(wt, &job.title) {
                                        let pw = parse_openalex_work(w);
                                        combined = Some(match combined {
                                            Some(acc) => merge_cached_works(acc, pw),
                                            None => pw,
                                        });
                                    }
                                }
                            }

                            if let Some(cw) = combined {
                                let needs_conference_merge = cw.referenced_works.is_empty()
                                    && normalize_title(&job.title).len() >= MIN_TITLE_LEN;
                                let merged_cw = match cache.remove(&job.key) {
                                    Some(prev) if prev.found => merge_cached_works(prev, cw),
                                    _ => cw,
                                };
                                cache.insert(job.key.clone(), merged_cw);
                                matched_keys.insert(job.key.clone());
                                // If arXiv DOI matched a bare preprint record without refs, also merge published edition by title!
                                if needs_conference_merge && seen_title_keys.insert(job.key.clone()) {
                                    title_fallback.push(TitleJob {
                                        key: job.key.clone(),
                                        title: job.title.clone(),
                                    });
                                }
                            }
                        }
                    }
                }
                FetchOutcome::BadRequest => {
                    // Bad DOI in batch — fall back to title lookup for each paper in this chunk
                }
                FetchOutcome::Retryable => {
                    batch_failed_transient = true;
                }
            }

            if batch_failed_transient {
                // Never poison cache on transient 429/timeout!
                continue;
            }

            for job in chunk {
                if !matched_keys.contains(&job.key) {
                    if normalize_title(&job.title).len() >= MIN_TITLE_LEN {
                        if seen_title_keys.insert(job.key.clone()) {
                            title_fallback.push(TitleJob {
                                key: job.key.clone(),
                                title: job.title.clone(),
                            });
                        }
                    } else {
                        cache.insert(
                            job.key.clone(),
                            CachedWork {
                                found: false,
                                checked_at: now_secs(),
                                cache_version: CACHE_VERSION,
                                ..Default::default()
                            },
                        );
                    }
                }
            }
        }
    }

    // Stage 2: Parallel 4-worker `title.search` lookup for DOI-less, missed arXiv->conference, and retried papers
    let mut title_queue = need_title;
    title_queue.extend(title_fallback);
    let limit = if !retry_set.is_empty() {
        title_queue.len().min(60)
    } else {
        MAX_TITLE_LOOKUPS_PER_SYNC
    };
    let batch: Vec<TitleJob> = title_queue.into_iter().take(limit).collect();

    for wave in batch.chunks(PARALLEL_WORKERS) {
        let wave_res: Vec<(String, Result<Option<CachedWork>, ()>)> = std::thread::scope(|s| {
            let handles: Vec<_> = wave
                .iter()
                .map(|job| {
                    let c = &client;
                    s.spawn(move || (job.key.clone(), lookup_by_title(c, &job.title)))
                })
                .collect();
            handles.into_iter().filter_map(|h| h.join().ok()).collect()
        });

        for (key, res) in wave_res {
            match res {
                Ok(Some(found)) => {
                    let merged = match cache.remove(&key) {
                        Some(prev) if prev.found => merge_cached_works(prev, found),
                        _ => found,
                    };
                    cache.insert(key, merged);
                }
                Ok(None) => {
                    // Only mark as not_in_openalex if we didn't already have a found record from Stage 1
                    if let Some(c) = cache.get_mut(&key).filter(|c| c.found) {
                        c.checked_at = now_secs();
                    } else {
                        cache.insert(
                            key,
                            CachedWork {
                                found: false,
                                checked_at: now_secs(),
                                cache_version: CACHE_VERSION,
                                ..Default::default()
                            },
                        );
                    }
                }
                Err(()) => {
                    // Transient rate limit / network error — do NOT cache found: false
                }
            }
        }
    }
}

/// Text the subfield classifier reads, with how much each source counts.
pub struct ClassifyInput<'a> {
    pub title: &'a str,
    pub tags: &'a [String],
    pub topics: &'a [String],
    pub oa_subfield: Option<&'a str>,
    /// Normalized abstract / opening text (downloaded papers and local Zotero PDFs only).
    pub abstract_norm: &'a str,
}

/// Normalized text plus its tokens, with plural `-s` stripped so "LLMs", "GANs", "NeRFs" and
/// "ViTs" hit their acronyms.
struct Hay {
    text: String,
    tokens: HashSet<String>,
}

impl Hay {
    fn new(raw: &str) -> Self {
        let text = format!(" {} ", normalize_title(raw));
        let mut tokens = HashSet::new();
        for w in text.split_whitespace() {
            tokens.insert(w.to_string());
            if w.len() > 3 && w.ends_with('s') && !w.ends_with("ss") {
                tokens.insert(w[..w.len() - 1].to_string());
            }
        }
        Hay { text, tokens }
    }

    /// Keyword forms: `"=dit"` exact token, `"dino*"` token prefix (DINOv2, Qwen2, Llama3),
    /// multi-word phrases match on word boundaries, single words match as tokens.
    fn hit(&self, kw: &str) -> bool {
        if let Some(prefix) = kw.strip_suffix('*') {
            return self.tokens.iter().any(|t| t.starts_with(prefix));
        }
        let kw = kw.trim_start_matches('=');
        if kw.contains(' ') {
            self.text.contains(&format!(" {kw} ")) || self.text.contains(&format!(" {kw}s "))
        } else {
            self.tokens.contains(kw)
        }
    }
}

/// (subfield, [(keyword, weight)]). Weight 3 = defining phrase, 2 = strong, 1 = weak / generic
/// (only tips the balance together with other evidence).
const SUBFIELD_RULES: &[(&str, &[(&str, u32)])] = &[
    (
        "3d",
        &[
            ("3d", 3), ("nerf", 3), ("gaussian splatting", 3), ("3dgs", 3), ("radiance field", 3),
            ("point cloud", 3), ("voxel", 2), ("slam", 3), ("novel view synthesis", 3), ("novel view", 3),
            ("structure from motion", 3), ("sfm", 3), ("depth estimation", 3), ("monocular depth", 3),
            ("multi view stereo", 3), ("mvs", 2), ("mesh", 2), ("3d reconstruction", 3), ("scene reconstruction", 3),
            ("camera pose", 2), ("pose estimation", 1), ("4d", 2), ("occupancy", 2), ("lidar", 3),
            ("signed distance", 3), ("sdf", 2), ("implicit surface", 3), ("neural rendering", 3),
            ("stereo", 1), ("reconstruction", 1), ("rendering", 1), ("geometry", 1), ("shape", 1),
            ("avatar", 2), ("human body", 1), ("scene", 1),
        ],
    ),
    (
        "generative",
        &[
            ("diffusion", 3), ("flow matching", 3), ("score based", 3), ("denoising diffusion", 3),
            ("text to image", 3), ("text to video", 3), ("image generation", 3), ("video generation", 3),
            ("image synthesis", 3), ("generative model", 3), ("generative adversarial", 3), ("gan", 3),
            ("vae", 3), ("variational autoencoder", 3), ("autoregressive image", 3), ("rectified flow", 3),
            ("consistency model", 3), ("=dit", 3), ("latent diffusion", 3), ("normalizing flow", 3),
            ("stable diffusion", 3), ("inpainting", 2), ("image editing", 3), ("style transfer", 2),
            ("controlnet", 3), ("generation", 1), ("generative", 2), ("synthesis", 1), ("editing", 1),
        ],
    ),
    (
        "efficiency",
        &[
            ("quantization", 3), ("pruning", 3), ("knowledge distillation", 3), ("distillation", 2),
            ("flashattention", 3), ("flash attention", 3), ("kv cache", 3), ("lora", 3), ("peft", 3),
            ("parameter efficient", 3), ("low rank adaptation", 3), ("speculative decoding", 3),
            ("model compression", 3), ("mixture of experts", 3), ("moe", 3), ("token merging", 3),
            ("token pruning", 3), ("sparsity", 2), ("sparse attention", 3), ("linear attention", 2),
            ("compression", 2), ("acceleration", 2), ("latency", 2), ("throughput", 2), ("memory efficient", 2),
            ("efficient", 1), ("inference", 1), ("low rank", 1), ("kernel", 1), ("sparse", 1), ("hardware", 1),
        ],
    ),
    (
        "rl_agent",
        &[
            ("reinforcement learning", 3), ("robot", 3), ("robotic", 3), ("robotics", 3), ("manipulation", 2),
            ("embodied", 3), ("locomotion", 3), ("policy optimization", 3), ("policy gradient", 3),
            ("world model", 3), ("autonomous driving", 3), ("multi agent", 3), ("agent", 2), ("agentic", 3),
            ("tool use", 3), ("navigation", 2), ("imitation learning", 3), ("imitation", 2), ("actor critic", 3), ("offline rl", 3), ("=rl", 2),
            ("reward", 2), ("q learning", 3), ("markov decision", 3), ("policy", 1), ("planning", 1),
            ("control", 1), ("decision making", 1), ("game", 1),
        ],
    ),
    (
        "vision",
        &[
            ("computer vision", 3), ("vision transformer", 3), ("=vit", 3), ("image classification", 3),
            ("image recognition", 3), ("visual recognition", 3), ("object detection", 3), ("segmentation", 3),
            ("segment anything", 3), ("instance segmentation", 3), ("semantic segmentation", 3),
            ("vision language", 3), ("vlm", 3), ("visual question", 3), ("vqa", 3), ("image captioning", 3),
            ("multimodal", 2), ("multi modal", 2), ("clip", 3), ("dino*", 3), ("convolutional", 2), ("convolution", 2), ("cnn", 2), ("residual network", 2), ("residual net", 2),
            ("resnet", 3), ("imagenet", 3), ("optical flow", 3), ("tracking", 2), ("ocr", 3), ("video understanding", 3),
            ("action recognition", 3), ("super resolution", 3), ("person re identification", 3), ("detr", 3),
            ("yolo", 3), ("open vocabulary", 2), ("visual", 2), ("vision", 2), ("image", 1), ("video", 1),
            ("pixel", 1), ("detection", 1), ("caption", 1),
        ],
    ),
    (
        "llm",
        &[
            ("large language model", 3), ("language model", 3), ("llm", 3), ("gpt*", 3), ("bert", 3), ("roberta", 3),
            ("llama*", 3), ("qwen*", 3), ("mistral", 3), ("gemma", 3), ("chatgpt", 3), ("=rag", 3),
            ("retrieval augmented", 3), ("prompt", 2), ("prompting", 2), ("in context learning", 3),
            ("chain of thought", 3), ("reasoning", 2), ("alignment", 2), ("rlhf", 3), ("dpo", 3),
            ("preference optimization", 3), ("instruction tuning", 3), ("instruction following", 3),
            ("tokenizer", 2), ("tokenization", 2), ("long context", 3), ("code generation", 3),
            ("natural language processing", 3), ("nlp", 3), ("machine translation", 3), ("question answering", 2),
            ("summarization", 3), ("hallucination", 3), ("word embedding", 3), ("pre training", 1),
            ("transformer", 1), ("attention", 1), ("language", 1), ("text", 1), ("natural language", 1),
            ("sentence", 1), ("chatbot", 2), ("language understanding", 3), ("generative pre training", 3),
            ("lstm", 2), ("recurrent neural", 2), ("rnn", 2), ("gru", 2), ("seq2seq", 3), ("sequence to sequence", 3), ("word2vec", 3),
        ],
    ),
    (
        "theory",
        &[
            ("convergence", 3), ("generalization bound", 3), ("generalization", 2), ("scaling law", 3),
            ("neural tangent", 3), ("information theory", 3), ("information theoretic", 3), ("bayesian", 2),
            ("causal", 2), ("causality", 3), ("representation learning", 2), ("self supervised", 2),
            ("contrastive learning", 2), ("interpretability", 3), ("mechanistic", 3), ("grokking", 3),
            ("loss landscape", 3), ("theoretical", 3), ("theory", 2), ("stochastic gradient", 3), ("sgd", 3),
            ("adam", 2), ("optimizer", 2), ("regularization", 2), ("dropout", 2), ("batch normalization", 3),
            ("normalization", 1), ("optimization", 1), ("kernel method", 3), ("gaussian process", 3),
            ("adversarial example", 3), ("robustness", 1), ("explainab*", 2), ("fairness", 2), ("privacy", 1),
            ("federated", 2), ("continual learning", 2), ("meta learning", 2), ("few shot", 1), ("domain adaptation", 2),
        ],
    ),
    (
        "audio_sci",
        &[
            ("speech", 3), ("audio", 3), ("music", 3), ("asr", 3), ("speech recognition", 3),
            ("text to speech", 3), ("tts", 3), ("speaker", 2), ("protein", 3), ("molecule", 3), ("molecular", 3),
            ("drug", 3), ("chemistry", 3), ("chemical", 2), ("materials", 2), ("weather", 3), ("climate", 3),
            ("physics", 2), ("pde", 2), ("medical", 3), ("clinical", 3), ("pathology", 3), ("radiology", 3),
            ("biomedical", 3), ("genomic", 3), ("gene", 2), ("cell", 1), ("brain", 2), ("eeg", 3), ("fmri", 3),
            ("graph neural", 3), ("gnn", 3), ("alphafold", 3), ("biology", 3), ("time series", 3),
            ("forecasting", 2), ("recommendation", 2), ("recommender", 3), ("graph", 1), ("signal", 1),
        ],
    ),
];

/// OpenAlex's own subfield, when nothing in the text decides.
fn subfield_from_openalex(oa: &str) -> Option<&'static str> {
    let o = oa.to_lowercase();
    if o.contains("computer vision") {
        Some("vision")
    } else if o.contains("signal processing") || o.contains("acoustics") || o.contains("speech") {
        Some("audio_sci")
    } else if o.contains("computational theory") || o.contains("statistics") || o.contains("mathemat") {
        Some("theory")
    } else if o.contains("control") || o.contains("robot") {
        Some("rl_agent")
    } else if o.contains("language") || o.contains("linguistic") {
        Some("llm")
    } else if o.contains("hardware") || o.contains("architecture") {
        Some("efficiency")
    } else if o.contains("graphics") {
        Some("3d")
    } else if o.contains("molecular")
        || o.contains("biochem")
        || o.contains("genetic")
        || o.contains("health")
        || o.contains("radiology")
        || o.contains("physics")
        || o.contains("chemistry")
    {
        Some("audio_sci")
    } else {
        None
    }
}

/// Scores every subfield; the title counts most, then tags, then OpenAlex topics and the abstract.
pub fn subfield_scores(input: &ClassifyInput) -> Vec<(&'static str, u32)> {
    let title = Hay::new(input.title);
    let tags = Hay::new(&input.tags.join(" ; "));
    let topics = Hay::new(&input.topics.join(" ; "));
    let abs = Hay::new(input.abstract_norm);
    let has_abs = !input.abstract_norm.is_empty();
    let oa_pick = input.oa_subfield.and_then(subfield_from_openalex);
    SUBFIELD_RULES
        .iter()
        .map(|(cat, kws)| {
            let mut score = 0u32;
            let mut abs_score = 0u32;
            for (kw, w) in kws.iter() {
                if title.hit(kw) {
                    score += w * 3;
                }
                if tags.hit(kw) {
                    score += w * 2;
                }
                if topics.hit(kw) {
                    score += w;
                }
                if has_abs && abs.hit(kw) {
                    abs_score += w;
                }
            }
            // The abstract mentions everything in passing; cap it so it can't outvote the title.
            score += abs_score.min(9);
            if oa_pick == Some(*cat) {
                score += 3;
            }
            (*cat, score)
        })
        .collect()
}

/// Classifies a paper into one of 8 AI subfields (or `"other"` when the evidence is too thin).
pub fn classify_subfield(input: &ClassifyInput) -> &'static str {
    let scores = subfield_scores(input);
    let mut best = ("other", 0u32);
    for (cat, sc) in scores {
        if sc > best.1 {
            best = (cat, sc);
        }
    }
    if best.1 >= 3 {
        best.0
    } else {
        input.oa_subfield.and_then(subfield_from_openalex).unwrap_or("other")
    }
}

/// Back-compat wrapper (title, tags, topics only).
pub fn classify_ai_subfield(title: &str, tags: &[String], topics: &[String]) -> &'static str {
    classify_subfield(&ClassifyInput {
        title,
        tags,
        topics,
        oa_subfield: None,
        abstract_norm: "",
    })
}

// ---- Local reference extraction (downloaded docs + Zotero local PDFs) -------------------------

fn head_num_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?:[0-9]+(?:\.[0-9]+)*|[ivxlc]{1,6}|[a-z])[\.\):]?\s+").unwrap())
}

fn ref_mark_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\[\d{1,3}\]").unwrap())
}

fn old_arxiv_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\b((?:hep-th|hep-ph|hep-ex|hep-lat|astro-ph|cond-mat|gr-qc|math-ph|nucl-th|nucl-ex|quant-ph|physics|math|cs|nlin|q-bio|q-fin|stat)(?:\.[a-z]{2})?/\d{7})(?:v\d+)?\b").unwrap()
    })
}

/// Heading text without section numbering ("7 References", "VII. REFERENCES", "A. Appendix").
fn heading_norm(h: &str) -> String {
    let lower = h.trim().to_lowercase();
    let stripped = head_num_re().replace(&lower, "");
    stripped
        .trim()
        .trim_end_matches([':', '.'])
        .trim()
        .to_string()
}

fn is_refs_heading(h: &str) -> bool {
    let n = heading_norm(h);
    if n.is_empty() || n.chars().count() > 40 {
        return false;
    }
    const HEADS: &[&str] = &[
        "references", "reference", "bibliography", "literature cited", "works cited",
        "cited literature", "references and notes", "literature", "참고문헌", "참고 문헌",
        "参考文献", "literaturverzeichnis", "références", "referencias", "referências", "bibliographie",
    ];
    HEADS.iter().any(|k| n == *k || n.starts_with(&format!("{k} ")))
}

fn is_appendix_heading(h: &str) -> bool {
    let n = heading_norm(h);
    ["appendix", "appendices", "supplementary", "supplemental", "부록"]
        .iter()
        .any(|k| n.starts_with(k))
}

/// Splits a bibliography chunk into entries on `[n]` markers, else on line breaks.
fn split_entries(text: &str, out: &mut Vec<String>) {
    let marks: Vec<usize> = ref_mark_re().find_iter(text).map(|m| m.start()).collect();
    if marks.len() >= 2 {
        let mut starts = marks;
        if starts[0] > 0 && !text[..starts[0]].trim().is_empty() {
            starts.insert(0, 0);
        }
        for (i, &st) in starts.iter().enumerate() {
            let end = starts.get(i + 1).copied().unwrap_or(text.len());
            let e = text[st..end].trim();
            if !e.is_empty() {
                out.push(e.to_string());
            }
        }
    } else {
        for line in text.lines() {
            let l = line.trim();
            if !l.is_empty() {
                out.push(l.to_string());
            }
        }
    }
}

struct RawRefs {
    entries: Vec<String>,
    /// Text scanned for arXiv IDs / DOIs (the bibliography, or the whole paper when none was found).
    id_text: String,
    abstract_raw: String,
    found_section: bool,
}

fn block_text(b: &Block) -> Option<String> {
    match b {
        Block::Heading { unit, .. } | Block::Para { unit } => Some(unit.sentences.join(" ")),
        Block::Static { text, .. } => Some(text.clone()),
        _ => None,
    }
}

fn refs_from_doc(doc: &crate::model::Doc) -> RawRefs {
    let mut entries = Vec::new();
    let mut refs_text = String::new();
    let mut abstract_raw = String::new();
    let mut in_refs = false;
    let mut refs_level = 0u8;
    let mut found = false;
    let mut in_abstract = false;
    let half = doc.blocks.len() / 2;
    for (i, b) in doc.blocks.iter().enumerate() {
        if let Block::Heading { level, unit } = b {
            let h = unit.sentences.join(" ");
            if is_refs_heading(&h) {
                in_refs = true;
                found = true;
                refs_level = *level;
                in_abstract = false;
                continue;
            }
            if in_refs && (is_appendix_heading(&h) || *level <= refs_level) {
                in_refs = false;
            }
            in_abstract = heading_norm(&h) == "abstract";
            continue;
        }
        let Some(text) = block_text(b) else { continue };
        if in_refs {
            split_entries(&text, &mut entries);
            refs_text.push_str(&text);
            refs_text.push('\n');
            continue;
        }
        // Layouts that glue the heading onto the first entry: "References [1] A. Vaswani, ...".
        if !found && i >= half {
            let t = text.trim_start();
            let lower: String = t.chars().take(16).collect::<String>().to_lowercase();
            if lower.starts_with("references") || lower.starts_with("bibliography") {
                found = true;
                in_refs = true;
                refs_level = u8::MAX;
                let rest = t.get(12..).unwrap_or("");
                split_entries(rest, &mut entries);
                refs_text.push_str(rest);
                refs_text.push('\n');
                continue;
            }
        }
        if matches!(b, Block::Para { .. }) && abstract_raw.len() < 1500 && (in_abstract || i < 12) {
            if !abstract_raw.is_empty() {
                abstract_raw.push(' ');
            }
            abstract_raw.push_str(&text);
        }
    }
    let id_text = if found {
        refs_text
    } else {
        doc.blocks.iter().filter_map(block_text).collect::<Vec<_>>().join("\n")
    };
    RawRefs { entries: if found { entries } else { Vec::new() }, id_text, abstract_raw, found_section: found }
}

/// Same, for PDFKit's plain text of a Zotero PDF (one line per text line).
fn refs_from_text(text: &str) -> RawRefs {
    let mut offset = 0usize;
    let mut refs_at: Option<usize> = None;
    for line in text.split_inclusive('\n') {
        if line.trim().chars().count() <= 40 && is_refs_heading(line) {
            refs_at = Some(offset + line.len());
        }
        offset += line.len();
    }
    let lower_head: String = text.chars().take(8000).collect::<String>().to_lowercase();
    let abstract_raw: String = match lower_head.find("abstract") {
        Some(pos) => lower_head[pos + 8..].chars().take(1500).collect(),
        None => lower_head.chars().take(1500).collect(),
    };
    let Some(start) = refs_at else {
        return RawRefs { entries: Vec::new(), id_text: text.to_string(), abstract_raw, found_section: false };
    };
    let mut refs = &text[start..];
    let mut off = 0usize;
    for line in refs.split_inclusive('\n') {
        if line.trim().chars().count() <= 40 && is_appendix_heading(line) {
            refs = &refs[..off];
            break;
        }
        off += line.len();
    }
    let lines: Vec<&str> = refs.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    // Titles often wrap across two lines, so entries are overlapping 3-line windows.
    let mut entries = Vec::new();
    for w in 0..lines.len() {
        let end = (w + 3).min(lines.len());
        entries.push(lines[w..end].join(" "));
    }
    RawRefs { entries, id_text: refs.to_string(), abstract_raw, found_section: true }
}

fn finalize_refs(raw: RawRefs, doc_bytes: u64) -> CachedLocalRefs {
    let mut arxiv_ids: Vec<String> = Vec::new();
    let mut dois: Vec<String> = Vec::new();
    let mut seen_a = HashSet::new();
    let mut seen_d = HashSet::new();
    for cap in arxiv_re().captures_iter(&raw.id_text) {
        let s = cap[1].to_lowercase();
        if seen_a.insert(s.clone()) {
            arxiv_ids.push(s);
        }
    }
    for cap in old_arxiv_re().captures_iter(&raw.id_text) {
        let s = cap[1].to_lowercase();
        if seen_a.insert(s.clone()) {
            arxiv_ids.push(s);
        }
    }
    for cap in doi_re().captures_iter(&raw.id_text) {
        if let Some(d) = normalize_doi(&cap[1]) {
            if let Some(a) = arxiv_from_doi(&d) {
                if seen_a.insert(a.clone()) {
                    arxiv_ids.push(a);
                }
            }
            if seen_d.insert(d.clone()) {
                dois.push(d);
            }
        }
    }
    let entries: Vec<String> = raw
        .entries
        .iter()
        .map(|e| normalize_title(e))
        .filter(|e| e.len() >= 8)
        .take(4000)
        .collect();
    let mut abstract_norm = normalize_title(&raw.abstract_raw);
    if abstract_norm.len() > 1500 {
        let mut cut = 1500;
        while !abstract_norm.is_char_boundary(cut) {
            cut -= 1;
        }
        abstract_norm.truncate(cut);
    }
    CachedLocalRefs {
        doc_bytes,
        has_refs: raw.found_section && !entries.is_empty(),
        arxiv_ids,
        dois,
        ref_norm: String::new(),
        entries,
        abstract_norm,
        version: LOCAL_REFS_VERSION,
    }
}

fn parse_local_pdf(path: &Path, size: u64) -> CachedLocalRefs {
    let empty = || CachedLocalRefs { doc_bytes: size, version: LOCAL_REFS_VERSION, ..Default::default() };
    if size == 0 || size > LOCAL_PDF_MAX_BYTES {
        return empty();
    }
    let Ok(bytes) = std::fs::read(path) else { return empty() };
    let text = std::panic::catch_unwind(|| crate::pdfkit::extract(&bytes).map(|x| x.plain_text))
        .ok()
        .flatten()
        .unwrap_or_default();
    if text.trim().is_empty() {
        return empty();
    }
    finalize_refs(refs_from_text(&text), size)
}

// ---- Title matching against bibliographies ------------------------------------------------------

/// Words too common to anchor a title match or to make two papers "related".
const GENERIC_WORDS: &[&str] = &[
    "using", "based", "model", "models", "neural", "learning", "network", "networks", "towards", "toward",
    "large", "vision", "language", "deep", "approach", "method", "methods", "data", "scale", "efficient",
    "improved", "novel", "analysis", "study", "framework", "robust", "simple", "general", "task", "tasks",
    "training", "through", "without", "their", "these", "paper", "survey", "via", "with", "from", "for",
    "and", "the", "into", "beyond", "what", "when", "how", "can", "are", "all", "you", "need", "one",
    "new", "two", "more", "less", "better", "fast", "faster", "high", "low", "level", "real", "time",
];

struct TitleKey {
    id: String,
    /// " normalized title " for word-boundary phrase matching (short titles).
    phrase: String,
    squash: String,
    anchor: String,
    /// Distinctive tokens for the fuzzy per-entry fallback.
    tokens: Vec<String>,
}

fn make_title_key(id: &str, title: &str) -> Option<TitleKey> {
    let norm = normalize_title(title);
    let squash = squash(title);
    if norm.len() < 10 || squash.len() < 9 || norm.split_whitespace().count() < 2 {
        return None;
    }
    let tokens: Vec<String> = norm
        .split_whitespace()
        .filter(|w| w.len() >= 3 && !GENERIC_WORDS.contains(w))
        .map(String::from)
        .collect();
    let anchor = norm
        .split_whitespace()
        .filter(|w| w.len() >= 4 && !GENERIC_WORDS.contains(w))
        .max_by_key(|w| w.len())
        .or_else(|| norm.split_whitespace().max_by_key(|w| w.len()))
        .unwrap_or("")
        .to_string();
    Some(TitleKey { id: id.to_string(), phrase: format!(" {norm} "), squash, anchor, tokens })
}

/// Paper ids whose titles appear in this bibliography.
fn match_titles_in_refs(entry: &CachedLocalRefs, keys: &[TitleKey], prefix_index: &HashMap<&[u8], Vec<usize>>) -> HashSet<usize> {
    let mut hits: HashSet<usize> = HashSet::new();
    if entry.entries.is_empty() {
        return hits;
    }
    // 1. Squashed scan: one pass over the bibliography, keyed on each long title's first 10 chars.
    let mut blob = String::with_capacity(entry.entries.iter().map(|e| e.len()).sum::<usize>() + entry.entries.len());
    for e in &entry.entries {
        blob.push_str(&squash(e));
        blob.push('|');
    }
    let bytes = blob.as_bytes();
    if bytes.len() >= 10 {
        for i in 0..=bytes.len() - 10 {
            if let Some(cands) = prefix_index.get(&bytes[i..i + 10]) {
                for &k in cands {
                    if bytes[i..].starts_with(keys[k].squash.as_bytes()) {
                        hits.insert(k);
                    }
                }
            }
        }
    }
    // 2. Short titles: exact phrase on word boundaries, prefiltered by the anchor word.
    let words: HashSet<&str> = entry.entries.iter().flat_map(|e| e.split_whitespace()).collect();
    let mut joined: Option<String> = None;
    for (k, key) in keys.iter().enumerate() {
        if key.squash.len() >= 20 || hits.contains(&k) || !words.contains(key.anchor.as_str()) {
            continue;
        }
        let j = joined.get_or_insert_with(|| format!(" {} ", entry.entries.join(" | ")));
        if j.contains(&key.phrase) {
            hits.insert(k);
        }
    }
    // 3. Fuzzy: one short entry holding ≥ 90% of a long title's distinctive words (wording drift,
    //    "&" vs "and", dropped subtitles).
    let mut by_word: HashMap<&str, Vec<usize>> = HashMap::new();
    for (ei, e) in entry.entries.iter().enumerate() {
        if e.len() > 420 {
            continue;
        }
        for w in e.split_whitespace() {
            let v = by_word.entry(w).or_default();
            if v.last() != Some(&ei) {
                v.push(ei);
            }
        }
    }
    for (k, key) in keys.iter().enumerate() {
        if hits.contains(&k) || key.tokens.len() < 5 {
            continue;
        }
        let Some(cands) = by_word.get(key.anchor.as_str()) else { continue };
        for &ei in cands {
            let ew: HashSet<&str> = entry.entries[ei].split_whitespace().collect();
            let have = key.tokens.iter().filter(|t| ew.contains(t.as_str())).count();
            if have * 10 >= key.tokens.len() * 9 {
                hits.insert(k);
                break;
            }
        }
    }
    hits
}

/// Resolves OpenAlex IDs that library papers cite but that map to no library record (usually the
/// other edition of a paper in the library) into title / DOI / arXiv, cached permanently.
fn sync_refmeta(wanted: Vec<String>, refmeta: &mut HashMap<String, RefMeta>) {
    if wanted.is_empty() {
        return;
    }
    let client = http();
    let chunks: Vec<Vec<String>> = wanted.chunks(50).map(|c| c.to_vec()).collect();
    for wave in chunks.chunks(PARALLEL_WORKERS) {
        if REMOTE_BLOCKED.load(Ordering::Relaxed) {
            break;
        }
        let results: Vec<(Vec<String>, Option<serde_json::Value>)> = std::thread::scope(|s| {
            let handles: Vec<_> = wave
                .iter()
                .map(|chunk| {
                    let c = &client;
                    s.spawn(move || {
                        let short: Vec<&str> = chunk.iter().map(|w| w.rsplit('/').next().unwrap_or(w)).collect();
                        let joined = short.join("|");
                        let mut out = None;
                        for field in ["openalex", "ids.openalex"] {
                            let url = format!("{OPENALEX_WORKS}?filter={field}:{joined}&per-page=50&select=id,doi,title,locations");
                            match get_json(c, &url) {
                                FetchOutcome::Ok(v) => {
                                    out = Some(v);
                                    break;
                                }
                                FetchOutcome::BadRequest => continue,
                                FetchOutcome::Retryable => break,
                            }
                        }
                        (chunk.clone(), out)
                    })
                })
                .collect();
            handles.into_iter().filter_map(|h| h.join().ok()).collect()
        });
        for (chunk, json) in results {
            let Some(json) = json else { continue };
            let mut got: HashSet<String> = HashSet::new();
            if let Some(arr) = json.get("results").and_then(|x| x.as_array()) {
                for w in arr {
                    let Some(id) = w.get("id").and_then(|x| x.as_str()) else { continue };
                    let doi = w.get("doi").and_then(|x| x.as_str()).and_then(normalize_doi);
                    let arxiv = doi.as_deref().and_then(arxiv_from_doi).or_else(|| openalex_work_arxiv_ids(w).into_iter().next());
                    let title = normalize_title(w.get("title").and_then(|x| x.as_str()).unwrap_or(""));
                    got.insert(id.to_string());
                    refmeta.insert(id.to_string(), RefMeta { doi, arxiv, title });
                }
            }
            // The request succeeded: IDs it didn't return are deleted/merged works; don't ask again.
            for w in chunk {
                if !got.contains(&w) {
                    refmeta.entry(w).or_default();
                }
            }
        }
    }
}

/// Builds the unified citation lineage graph across Local + Zotero libraries.
pub fn build_full_graph(
    app_data: &Path,
    lib: &Library,
    zotero_items: &[ZoteroGraphSeed],
    collection_key: Option<&str>,
    fetch_remote: bool,
    retry_ids: &[String],
    zotero_local_dir: Option<&str>,
) -> CitationGraph {
    let local_metas = lib.list();
    let mut papers: Vec<UnifiedPaper> = Vec::new();
    let mut by_arxiv: HashMap<String, usize> = HashMap::new();
    let mut by_doi: HashMap<String, usize> = HashMap::new();
    let mut by_id: HashMap<String, usize> = HashMap::new();
    let mut by_squash: HashMap<String, usize> = HashMap::new();

    // 1. Seed with Zotero items (if connected & supplied)
    for z in zotero_items {
        if let Some(col) = collection_key {
            if !col.is_empty() && !z.collections.iter().any(|c| c == col) {
                continue;
            }
        }
        let z_id = format!("zotero-{}", z.key.to_lowercase());
        if by_id.contains_key(&z_id) {
            continue;
        }
        let doi = normalize_doi(&z.doi).or_else(|| normalize_doi(&z.url).filter(|_| z.url.contains("doi.org")));
        let aid = z
            .arxiv_id
            .as_deref()
            .and_then(arxiv::parse_id)
            .or_else(|| arxiv::parse_id(&z.url))
            .or_else(|| doi.as_deref().and_then(arxiv_from_doi))
            .map(|s| strip_version(&s));
        let year = parse_year_str(&z.year).or_else(|| aid.as_deref().and_then(year_from_arxiv));
        let idx = papers.len();
        papers.push(UnifiedPaper {
            id: z_id.clone(),
            local_doc_id: None,
            title: z.title.clone(),
            short_title: z.short_title.clone(),
            year,
            arxiv_id: aid.clone(),
            doi: doi.clone(),
            zotero_key: Some(z.key.clone()),
            collections: z.collections.clone(),
            tags: z.tags.clone(),
            downloaded: false,
            attachment_key: z.attachment_key.clone().filter(|k| !k.is_empty()),
        });
        by_id.insert(z_id, idx);
        if let Some(a) = aid {
            by_arxiv.entry(a.to_lowercase()).or_insert(idx);
        }
        if let Some(d) = doi {
            by_doi.entry(d).or_insert(idx);
        }
        let sq = squash(&z.title);
        if sq.len() >= 16 {
            by_squash.entry(sq).or_insert(idx);
        }
    }

    // 2. Merge locally downloaded papers (marking downloaded = true or adding local-only papers)
    for m in local_metas {
        let aid = arxiv::parse_id(&m.source)
            .or_else(|| m.id.strip_prefix("arxiv-").map(|r| r.replace('_', "/")))
            .map(|s| strip_version(&s));
        let doi = normalize_doi(&m.source).filter(|_| m.source.contains("10."));
        let sq = squash(&m.title);

        let existing_idx = by_id
            .get(&m.id)
            .copied()
            .or_else(|| aid.as_deref().and_then(|a| by_arxiv.get(&a.to_lowercase()).copied()))
            .or_else(|| doi.as_deref().and_then(|d| by_doi.get(d).copied()))
            .or_else(|| if sq.len() >= 16 { by_squash.get(&sq).copied() } else { None });

        if let Some(idx) = existing_idx {
            let p = &mut papers[idx];
            p.downloaded = true;
            p.local_doc_id = Some(m.id.clone());
            if p.arxiv_id.is_none() {
                p.arxiv_id = aid.clone();
            }
            if p.doi.is_none() {
                p.doi = doi.clone();
            }
            if p.year.is_none() {
                p.year = aid.as_deref().and_then(year_from_arxiv);
            }
            by_id.insert(m.id.clone(), idx);
        } else if collection_key.is_none_or(|c| c.is_empty()) {
            let yr = aid.as_deref().and_then(year_from_arxiv);
            let idx = papers.len();
            papers.push(UnifiedPaper {
                id: m.id.clone(),
                local_doc_id: Some(m.id.clone()),
                title: m.title.clone(),
                short_title: String::new(),
                year: yr,
                arxiv_id: aid.clone(),
                doi: doi.clone(),
                zotero_key: None,
                collections: Vec::new(),
                tags: Vec::new(),
                downloaded: true,
                attachment_key: None,
            });
            by_id.insert(m.id, idx);
            if let Some(a) = aid {
                by_arxiv.entry(a.to_lowercase()).or_insert(idx);
            }
            if let Some(d) = doi {
                by_doi.entry(d).or_insert(idx);
            }
            if sq.len() >= 16 {
                by_squash.entry(sq).or_insert(idx);
            }
        }
    }

    // 3. Load persistent OpenAlex cache & optionally sync missing/stale/retried papers
    let mut cache = load_cache(app_data);
    let retry_set: HashSet<String> = retry_ids.iter().cloned().collect();
    let syncing = fetch_remote || !retry_set.is_empty();
    REMOTE_BLOCKED.store(false, Ordering::Relaxed);
    REMOTE_OK.store(0, Ordering::Relaxed);
    REMOTE_FAIL.store(0, Ordering::Relaxed);
    if syncing {
        sync_openalex(&papers, &mut cache, &retry_set);
        save_cache(app_data, &cache);
    }

    let overrides = load_overrides(app_data);

    // 3b. Local references: downloaded docs always; Zotero local PDFs during syncs, within a budget.
    let mut refs_cache = load_local_refs_cache(app_data);
    let mut refs_cache_dirty = false;
    let local_dir = zotero_local_dir.map(str::trim).filter(|d| !d.is_empty());
    let mut refs_key_of: HashMap<String, String> = HashMap::new();
    let mut pdf_jobs: Vec<(String, PathBuf, u64)> = Vec::new();
    for p in &papers {
        if let Some(ref local_id) = p.local_doc_id {
            refs_key_of.insert(p.id.clone(), local_id.clone());
            refs_cache_dirty |= read_local_refs(lib, local_id, &mut refs_cache);
            continue;
        }
        let (Some(dir), Some(att)) = (local_dir, p.attachment_key.as_deref()) else { continue };
        let Some(path) = crate::zotero::find_local_pdf(dir, att) else { continue };
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let key = format!("zotpdf:{att}");
        refs_key_of.insert(p.id.clone(), key.clone());
        let fresh = refs_cache
            .get(&key)
            .is_some_and(|e| e.doc_bytes == size && e.version >= LOCAL_REFS_VERSION);
        if !fresh {
            pdf_jobs.push((key, path, size));
        }
    }
    if syncing && !pdf_jobs.is_empty() {
        let started = std::time::Instant::now();
        let mut done = 0usize;
        for wave in pdf_jobs.chunks(PARALLEL_WORKERS) {
            if started.elapsed() > LOCAL_PDF_BUDGET {
                break;
            }
            let parsed: Vec<(String, CachedLocalRefs)> = std::thread::scope(|s| {
                let hs: Vec<_> = wave
                    .iter()
                    .map(|(k, path, size)| s.spawn(move || (k.clone(), parse_local_pdf(path, *size))))
                    .collect();
                hs.into_iter().filter_map(|h| h.join().ok()).collect()
            });
            done += parsed.len();
            for (k, v) in parsed {
                refs_cache.insert(k, v);
            }
            refs_cache_dirty = true;
        }
        pdf_jobs.drain(..done.min(pdf_jobs.len()));
    }
    let local_pending = pdf_jobs.len();
    if refs_cache_dirty {
        save_local_refs_cache(app_data, &refs_cache);
    }

    // Count how many papers still need OpenAlex lookup (uncached or stale)
    let uncached_count = papers
        .iter()
        .filter(|p| {
            cache_needs_refresh(cache.get(&lookup_key(p)))
                && (openalex_query_doi(p).is_some() || normalize_title(&p.title).len() >= MIN_TITLE_LEN)
        })
        .count()
        + local_pending;

    // 4. Lookup tables across ALL unified papers
    let mut openalex_to_paper: HashMap<String, String> = HashMap::new();
    let mut arxiv_to_paper: HashMap<String, String> = HashMap::new();
    let mut doi_to_paper: HashMap<String, String> = HashMap::new();
    let mut title_to_paper: HashMap<String, String> = HashMap::new();
    let mut keys: Vec<TitleKey> = Vec::new();
    let mut valid_ids: HashSet<String> = HashSet::new();

    for p in &papers {
        valid_ids.insert(p.id.clone());
        if let Some(ref a) = p.arxiv_id {
            arxiv_to_paper.insert(a.to_lowercase(), p.id.clone());
        }
        if let Some(ref d) = p.doi {
            doi_to_paper.insert(d.clone(), p.id.clone());
        }
        let nt = normalize_title(&p.title);
        if nt.len() >= 14 {
            title_to_paper.entry(nt).or_insert_with(|| p.id.clone());
        }
        if let Some(k) = make_title_key(&p.id, &p.title) {
            keys.push(k);
        }
        // Subtitle-stripped variants ("DPT: Vision Transformers for Dense Prediction").
        if let Some((left, right)) = p.title.split_once(':') {
            for part in [left, right] {
                if squash(part).len() >= 18 {
                    if let Some(k) = make_title_key(&p.id, part) {
                        keys.push(k);
                    }
                }
            }
        }
        if let Some(cw) = cache.get(&lookup_key(p)) {
            if let Some(ref oaid) = cw.openalex_id {
                openalex_to_paper.insert(oaid.clone(), p.id.clone());
            }
            for alt in &cw.alt_openalex_ids {
                openalex_to_paper.insert(alt.clone(), p.id.clone());
            }
        }
    }
    let mut prefix_index: HashMap<&[u8], Vec<usize>> = HashMap::new();
    for (k, key) in keys.iter().enumerate() {
        if key.squash.len() >= 20 {
            prefix_index.entry(&key.squash.as_bytes()[..10]).or_default().push(k);
        }
    }

    let mut edge_map: HashMap<(String, String), String> = HashMap::new();
    let mut local_parsed_ids: HashSet<String> = HashSet::new();
    let add_edge = |map: &mut HashMap<(String, String), String>, src: &str, dst: &str, kind: &str| {
        if src != dst {
            map.entry((src.to_string(), dst.to_string())).or_insert_with(|| kind.to_string());
        }
    };

    // 4a. Local bibliographies: arXiv IDs, DOIs, then titles.
    for p in &papers {
        let Some(entry) = refs_key_of.get(&p.id).and_then(|k| refs_cache.get(k)) else { continue };
        if entry.has_refs {
            local_parsed_ids.insert(p.id.clone());
        }
        for aid in &entry.arxiv_ids {
            if let Some(t) = arxiv_to_paper.get(aid) {
                add_edge(&mut edge_map, &p.id, t, "local");
            }
        }
        for d in &entry.dois {
            if let Some(t) = doi_to_paper.get(d) {
                add_edge(&mut edge_map, &p.id, t, "local");
            }
        }
        for k in match_titles_in_refs(entry, &keys, &prefix_index) {
            add_edge(&mut edge_map, &p.id, &keys[k].id, "local");
        }
    }

    // 4b. OpenAlex `referenced_works`, bridging editions through resolved reference metadata.
    let mut refmeta = load_refmeta(app_data);
    if syncing && !REMOTE_BLOCKED.load(Ordering::Relaxed) {
        let mut wanted: Vec<String> = Vec::new();
        let mut seen: HashSet<&str> = HashSet::new();
        for p in &papers {
            if let Some(cw) = cache.get(&lookup_key(p)).filter(|c| c.found) {
                for rw in &cw.referenced_works {
                    if !openalex_to_paper.contains_key(rw) && !refmeta.contains_key(rw) && seen.insert(rw.as_str()) {
                        wanted.push(rw.clone());
                    }
                }
            }
        }
        wanted.truncate(REFMETA_BATCHES_PER_SYNC * 50);
        if !wanted.is_empty() {
            sync_refmeta(wanted, &mut refmeta);
            save_refmeta(app_data, &refmeta);
        }
    }
    let squash_to_paper: HashMap<String, String> = papers
        .iter()
        .filter_map(|p| {
            let sq = squash(&p.title);
            (sq.len() >= 16).then(|| (sq, p.id.clone()))
        })
        .collect();
    for p in &papers {
        let Some(cw) = cache.get(&lookup_key(p)).filter(|c| c.found) else { continue };
        for rw in &cw.referenced_works {
            if let Some(t) = openalex_to_paper.get(rw) {
                add_edge(&mut edge_map, &p.id, t, "openalex");
                continue;
            }
            let Some(meta) = refmeta.get(rw) else { continue };
            let target = meta
                .doi
                .as_ref()
                .and_then(|d| doi_to_paper.get(d))
                .or_else(|| meta.arxiv.as_ref().and_then(|a| arxiv_to_paper.get(&a.to_lowercase())))
                .or_else(|| (meta.title.len() >= 14).then(|| title_to_paper.get(&meta.title)).flatten())
                .or_else(|| {
                    let sq = squash(&meta.title);
                    (sq.len() >= 16).then(|| squash_to_paper.get(&sq)).flatten()
                });
            if let Some(t) = target {
                add_edge(&mut edge_map, &p.id, t, "openalex");
            }
        }
    }

    // 4c. User manual edges (highest priority)
    let mut manual_touched: HashSet<String> = HashSet::new();
    for (src, dst) in &overrides.manual_edges {
        if valid_ids.contains(src) && valid_ids.contains(dst) && src != dst {
            edge_map.insert((src.clone(), dst.clone()), "manual".into());
            manual_touched.insert(src.clone());
            manual_touched.insert(dst.clone());
        }
    }

    let mut in_deg: HashMap<String, usize> = HashMap::new();
    let mut out_deg: HashMap<String, usize> = HashMap::new();
    for (src, dst) in edge_map.keys() {
        *out_deg.entry(src.clone()).or_insert(0) += 1;
        *in_deg.entry(dst.clone()).or_insert(0) += 1;
    }

    let mut indexed_count = 0usize;
    let mut unindexed_count = 0usize;

    let mut nodes: Vec<GraphNode> = papers
        .into_iter()
        .map(|p| {
            let key = lookup_key(&p);
            let cw = cache.get(&key);
            let oa_found = cw.map(|c| c.found).unwrap_or(false);
            let local_ok = local_parsed_ids.contains(&p.id);
            let has_manual = manual_touched.contains(&p.id);

            let (index_status, index_note) = if oa_found || local_ok {
                indexed_count += 1;
                ("indexed".to_string(), String::new())
            } else if has_manual {
                indexed_count += 1;
                ("manual".to_string(), String::new())
            } else {
                unindexed_count += 1;
                let can_title_search = normalize_title(&p.title).len() >= MIN_TITLE_LEN;
                let note = if !can_title_search && openalex_query_doi(&p).is_none() {
                    "no_id"
                } else if cache_needs_refresh(cw) {
                    "not_checked"
                } else {
                    "not_in_openalex"
                };
                ("unindexed".to_string(), note.to_string())
            };

            let year = p.year.or_else(|| cw.and_then(|c| c.year));
            let topics = cw.map(|c| c.topics.as_slice()).unwrap_or(&[]);
            let oa_subfield = cw.and_then(|c| c.oa_subfield.clone());
            let abstract_norm = refs_key_of
                .get(&p.id)
                .and_then(|k| refs_cache.get(k))
                .map(|e| e.abstract_norm.as_str())
                .unwrap_or("");
            let subfield = overrides.subfield_overrides.get(&p.id).cloned().unwrap_or_else(|| {
                classify_subfield(&ClassifyInput {
                    title: &p.title,
                    tags: &p.tags,
                    topics,
                    oa_subfield: oa_subfield.as_deref(),
                    abstract_norm,
                })
                .to_string()
            });

            let ind = *in_deg.get(&p.id).unwrap_or(&0);
            let outd = *out_deg.get(&p.id).unwrap_or(&0);
            let role = if ind == 0 && outd == 0 {
                "isolated"
            } else if (ind > 0 && outd == 0) || (ind >= 3 && ind >= outd.saturating_mul(2)) {
                "foundation"
            } else if (ind == 0 && outd > 0) || (outd >= 3 && ind <= 1 && outd >= ind.saturating_mul(3)) {
                "frontier"
            } else {
                "bridge"
            };

            GraphNode {
                id: p.id,
                title: p.title,
                short_title: p.short_title,
                year,
                arxiv_id: p.arxiv_id,
                doi: p.doi,
                zotero_key: p.zotero_key,
                collections: p.collections,
                downloaded: p.downloaded,
                subfield,
                topics: topics.to_vec(),
                oa_subfield,
                index_status,
                index_note,
                in_degree: ind,
                out_degree: outd,
                role: role.into(),
                subfield_inferred: false,
            }
        })
        .collect();

    // 5. Papers the text couldn't place take the majority subfield of what they cite / are cited by.
    {
        let pos: HashMap<String, usize> = nodes.iter().enumerate().map(|(i, n)| (n.id.clone(), i)).collect();
        let mut nbrs: Vec<Vec<usize>> = vec![Vec::new(); nodes.len()];
        for (s, d) in edge_map.keys() {
            if let (Some(&a), Some(&b)) = (pos.get(s), pos.get(d)) {
                nbrs[a].push(b);
                nbrs[b].push(a);
            }
        }
        for _round in 0..2 {
            let mut changes: Vec<(usize, String)> = Vec::new();
            for (i, n) in nodes.iter().enumerate() {
                if n.subfield != "other" || overrides.subfield_overrides.contains_key(&n.id) {
                    continue;
                }
                let mut votes: HashMap<&str, usize> = HashMap::new();
                for &j in &nbrs[i] {
                    let sf = nodes[j].subfield.as_str();
                    if sf != "other" {
                        *votes.entry(sf).or_insert(0) += 1;
                    }
                }
                if let Some((sf, _)) = votes.into_iter().max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(a.0))) {
                    changes.push((i, sf.to_string()));
                }
            }
            if changes.is_empty() {
                break;
            }
            for (i, sf) in changes {
                nodes[i].subfield = sf;
                nodes[i].subfield_inferred = true;
            }
        }
    }

    let related = related_links(&nodes);

    nodes.sort_by(|a, b| a.year.cmp(&b.year).then_with(|| b.in_degree.cmp(&a.in_degree)));

    let mut edges: Vec<GraphEdge> = edge_map
        .into_iter()
        .map(|((source, target), kind)| GraphEdge { source, target, kind })
        .collect();
    edges.sort_by(|a, b| a.source.cmp(&b.source).then_with(|| a.target.cmp(&b.target)));

    let remote_status = if !syncing {
        String::new()
    } else if REMOTE_BLOCKED.load(Ordering::Relaxed) {
        "rate_limited".into()
    } else if REMOTE_OK.load(Ordering::Relaxed) == 0 && REMOTE_FAIL.load(Ordering::Relaxed) > 0 {
        "offline".into()
    } else {
        "ok".into()
    };

    CitationGraph {
        nodes,
        edges,
        uncached_count,
        indexed_count,
        unindexed_count,
        related,
        remote_status,
        remote_key_set: openalex_key_set(),
        local_pending,
    }
}

/// For each paper with no citation link, up to two most similar papers in the view (IDF-weighted
/// overlap of distinctive title words, OpenAlex topics, tags and collections). Drawn as faint
/// "related" links so standalone papers sit next to their topic instead of drifting off.
fn related_links(nodes: &[GraphNode]) -> Vec<GraphEdge> {
    let n = nodes.len();
    if n < 3 {
        return Vec::new();
    }
    let feats: Vec<Vec<String>> = nodes
        .iter()
        .map(|nd| {
            let mut f: Vec<String> = Vec::new();
            for w in normalize_title(&nd.title).split_whitespace() {
                if w.len() < 4 || GENERIC_WORDS.contains(&w) || w.chars().all(|c| c.is_ascii_digit()) {
                    continue;
                }
                let w = if w.len() > 4 && w.ends_with('s') && !w.ends_with("ss") { &w[..w.len() - 1] } else { w };
                f.push(format!("w:{w}"));
            }
            for t in nd.topics.iter().take(3) {
                f.push(format!("t:{}", t.to_lowercase()));
            }
            for c in &nd.collections {
                f.push(format!("c:{c}"));
            }
            f.sort();
            f.dedup();
            f
        })
        .collect();
    let mut df: HashMap<&str, usize> = HashMap::new();
    for f in &feats {
        for t in f {
            *df.entry(t.as_str()).or_insert(0) += 1;
        }
    }
    let idf = |t: &str| -> f64 {
        let d = *df.get(t).unwrap_or(&1) as f64;
        // Collections are a weaker hint than shared words or topics.
        let w = if t.starts_with("c:") { 0.5 } else { 1.0 };
        w * ((n as f64 + 1.0) / d).ln().max(0.0)
    };
    let norms: Vec<f64> = feats.iter().map(|f| f.iter().map(|t| idf(t)).sum::<f64>().max(1e-9)).collect();
    let mut postings: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, f) in feats.iter().enumerate() {
        for t in f {
            postings.entry(t.as_str()).or_default().push(i);
        }
    }
    let mut out: Vec<GraphEdge> = Vec::new();
    let mut seen: HashSet<(usize, usize)> = HashSet::new();
    for (i, nd) in nodes.iter().enumerate() {
        if nd.in_degree + nd.out_degree > 0 || feats[i].is_empty() {
            continue;
        }
        let mut score: HashMap<usize, (f64, bool)> = HashMap::new();
        for t in &feats[i] {
            let Some(list) = postings.get(t.as_str()) else { continue };
            if list.len() > n / 3 + 2 {
                continue;
            }
            let w = idf(t);
            let content = !t.starts_with("c:");
            for &j in list {
                if j != i {
                    let e = score.entry(j).or_insert((0.0, false));
                    e.0 += w;
                    e.1 |= content;
                }
            }
        }
        let mut ranked: Vec<(usize, f64)> = score
            .into_iter()
            .filter(|(_, (_, content))| *content)
            .map(|(j, (s, _))| {
                let mut sim = s / (norms[i] * norms[j]).sqrt();
                if nodes[j].subfield == nd.subfield && nd.subfield != "other" {
                    sim += 0.06;
                }
                (j, sim)
            })
            .filter(|(_, sim)| *sim >= 0.22)
            .collect();
        ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        for (j, _) in ranked.into_iter().take(2) {
            if seen.insert((i.min(j), i.max(j))) {
                out.push(GraphEdge { source: nd.id.clone(), target: nodes[j].id.clone(), kind: "related".into() });
            }
        }
    }
    out
}

// ---- AI Agent Batch Domain Classification & Custom Research Domains --------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainDef {
    pub id: String,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AiDomainPlan {
    #[serde(default)]
    pub domains: Vec<DomainDef>,
    /// `paper_id` -> `domain.id`
    #[serde(default)]
    pub assignments: HashMap<String, String>,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomDomainDef {
    pub id: String,
    pub name: String,
    pub color: String,
    #[serde(default)]
    pub keywords: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CustomDomainConfig {
    #[serde(default)]
    pub domains: Vec<CustomDomainDef>,
    /// Manual per-paper overrides: `paper_id` -> `custom_domain.id`
    #[serde(default)]
    pub overrides: HashMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassifyPaperInput {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub year: Option<i32>,
    #[serde(default)]
    pub tags: Vec<String>,
}

fn ai_domains_path(app_data: &Path) -> PathBuf {
    app_data.join("graph_ai_domains.json")
}

fn custom_domains_path(app_data: &Path) -> PathBuf {
    app_data.join("graph_custom_domains.json")
}

pub fn load_ai_domains(app_data: &Path) -> AiDomainPlan {
    std::fs::read(ai_domains_path(app_data))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_ai_domains(app_data: &Path, plan: &AiDomainPlan) -> Result<(), String> {
    let path = ai_domains_path(app_data);
    let bytes = serde_json::to_vec_pretty(plan)
        .map_err(|_| "Couldn't serialize AI domain classification".to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &bytes)
        .map_err(|_| "Couldn't write AI domain classification".to_string())?;
    std::fs::rename(&tmp, &path)
        .map_err(|_| "Couldn't save AI domain classification".to_string())
}

pub fn load_custom_domains(app_data: &Path) -> CustomDomainConfig {
    if let Ok(b) = std::fs::read(custom_domains_path(app_data)) {
        if let Ok(cfg) = serde_json::from_slice::<CustomDomainConfig>(&b) {
            if !cfg.domains.is_empty() {
                return cfg;
            }
        }
    }
    // Clean research-ready starter defaults that users can freely edit/replace
    CustomDomainConfig {
        domains: vec![
            CustomDomainDef {
                id: "c_3d_gen".into(),
                name: "3D Generation".into(),
                color: "#8b5cf6".into(),
                keywords: vec!["3d".into(), "gaussian".into(), "nerf".into(), "mesh".into(), "trellis".into(), "radiance".into()],
            },
            CustomDomainDef {
                id: "c_depth_geo".into(),
                name: "Depth & Geometry".into(),
                color: "#06b6d4".into(),
                keywords: vec!["depth".into(), "stereo".into(), "slam".into(), "sfm".into(), "pose".into(), "reconstruction".into()],
            },
            CustomDomainDef {
                id: "c_vlm".into(),
                name: "VLM & Multimodal".into(),
                color: "#10b981".into(),
                keywords: vec!["vlm".into(), "multimodal".into(), "vision-language".into(), "clip".into(), "dino".into(), "segmentation".into()],
            },
            CustomDomainDef {
                id: "c_diffusion".into(),
                name: "Diffusion & Video".into(),
                color: "#ec4899".into(),
                keywords: vec!["diffusion".into(), "flow matching".into(), "video".into(), "sora".into(), "text-to-image".into()],
            },
            CustomDomainDef {
                id: "c_llm".into(),
                name: "LLM & Reasoning".into(),
                color: "#3b82f6".into(),
                keywords: vec!["gpt".into(), "llm".into(), "language model".into(), "transformer".into(), "reasoning".into(), "attention".into()],
            },
        ],
        overrides: HashMap::new(),
    }
}

pub fn save_custom_domains(app_data: &Path, cfg: &CustomDomainConfig) -> Result<CustomDomainConfig, String> {
    let path = custom_domains_path(app_data);
    let bytes = serde_json::to_vec_pretty(cfg)
        .map_err(|_| "Couldn't serialize custom domains".to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &bytes).map_err(|_| "Couldn't write custom domains".to_string())?;
    std::fs::rename(&tmp, &path).map_err(|_| "Couldn't save custom domains".to_string())?;
    Ok(cfg.clone())
}

fn extract_json_object(raw: &str) -> Option<&str> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    if end > start {
        Some(&raw[start..=end])
    } else {
        None
    }
}

/// Uses the connected AI agent to automatically cluster & label the user's library into 4–8 crisp
/// research sub-domains tailored specifically to the papers in their library, and caches the result.
pub fn ai_classify_domains(
    app_data: &Path,
    backend: &llm::Backend,
    papers: &[ClassifyPaperInput],
    lang: Lang,
) -> Result<AiDomainPlan, String> {
    if papers.is_empty() {
        return Err("No papers to classify".into());
    }
    let palette = [
        "#3b82f6", "#8b5cf6", "#06b6d4", "#ec4899", "#10b981", "#f59e0b", "#6366f1", "#f97316",
        "#14b8a6",
    ];
    let lang_hint = if lang == Lang::Ko {
        "Write concise domain names in Korean (or familiar short English/Korean AI terms like '3D 생성', '깊이 추정·기하', 'LLM·추론', 'VLM·멀티모달')."
    } else {
        "Write concise 2-3 word domain names in English (e.g., '3D Generation', 'Depth & Geometry', 'LLM & Reasoning')."
    };

    let system = format!(
        "You are an AI research librarian. Given a numbered list of research papers, discover 4 to 8 cohesive, mutually exclusive AI research sub-domains that best organize THIS specific library, and assign EVERY paper index to exactly one domain id.\n\
         {lang_hint}\n\
         Return ONLY valid JSON with no markdown fences and no extra text:\n\
         {{\"domains\":[{{\"id\":\"d1\",\"name\":\"...\",\"color\":\"#3b82f6\"}}],\"assignments\":{{\"0\":\"d1\",\"1\":\"d2\"}}}}"
    );

    // Send up to 160 papers in the taxonomy-discovery call (compact 1-line entries)
    let first_batch_len = papers.len().min(160);
    let mut lines = String::new();
    for (idx, p) in papers.iter().take(first_batch_len).enumerate() {
        let yr = p.year.map(|y| format!(" ({y})")).unwrap_or_default();
        let tags = if p.tags.is_empty() {
            String::new()
        } else {
            format!(" [{}]", p.tags.iter().take(3).cloned().collect::<Vec<_>>().join(", "))
        };
        lines.push_str(&format!("{idx}: {}{yr}{tags}\n", p.title.trim()));
    }

    let raw = backend.complete(&system, &lines, &AtomicBool::new(false))?;
    let json_slice = extract_json_object(&raw)
        .ok_or_else(|| "AI response did not contain a valid JSON object".to_string())?;
    let val: serde_json::Value = serde_json::from_str(json_slice)
        .map_err(|e| format!("Couldn't parse AI domain JSON: {e}"))?;

    let mut domains: Vec<DomainDef> = Vec::new();
    if let Some(arr) = val.get("domains").and_then(|x| x.as_array()) {
        for (i, d) in arr.iter().enumerate() {
            let id = d
                .get("id")
                .and_then(|x| x.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(|| format!("d{}", i + 1));
            let name = d
                .get("name")
                .and_then(|x| x.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(|| id.clone());
            let color = d
                .get("color")
                .and_then(|x| x.as_str())
                .map(str::trim)
                .filter(|s| s.starts_with('#') && (s.len() == 4 || s.len() == 7))
                .map(String::from)
                .unwrap_or_else(|| palette[i % palette.len()].to_string());
            if !domains.iter().any(|x| x.id == id) {
                domains.push(DomainDef { id, name, color });
            }
        }
    }
    if domains.is_empty() {
        return Err("AI returned no domain categories".into());
    }
    let valid_doms: HashSet<String> = domains.iter().map(|d| d.id.clone()).collect();
    let fallback_dom = domains[0].id.clone();

    let mut assignments: HashMap<String, String> = HashMap::new();
    if let Some(obj) = val.get("assignments").and_then(|x| x.as_object()) {
        for (k, v) in obj {
            let dom_id = v.as_str().unwrap_or("").trim().to_string();
            let chosen = if valid_doms.contains(&dom_id) {
                dom_id
            } else {
                fallback_dom.clone()
            };
            if let Ok(idx) = k.parse::<usize>() {
                if let Some(p) = papers.get(idx) {
                    assignments.insert(p.id.clone(), chosen);
                }
            } else if papers.iter().any(|p| p.id == *k) {
                assignments.insert(k.clone(), chosen);
            }
        }
    }

    // If library has >160 papers, classify remaining chunks into the discovered domain taxonomy
    if papers.len() > first_batch_len {
        let dom_list = domains
            .iter()
            .map(|d| format!("{}: {}", d.id, d.name))
            .collect::<Vec<_>>()
            .join(", ");
        let sys_more = format!(
            "Assign each numbered paper to one of these exact domain ids: [{dom_list}].\n\
             Return ONLY valid JSON: {{\"assignments\":{{\"160\":\"d1\"}}}}"
        );
        for chunk_start in (first_batch_len..papers.len()).step_by(140) {
            let chunk_end = (chunk_start + 140).min(papers.len());
            let mut body = String::new();
            for idx in chunk_start..chunk_end {
                body.push_str(&format!("{idx}: {}\n", papers[idx].title.trim()));
            }
            if let Ok(more_raw) = backend.complete(&sys_more, &body, &AtomicBool::new(false)) {
                if let Some(slice) = extract_json_object(&more_raw) {
                    if let Ok(mv) = serde_json::from_str::<serde_json::Value>(slice) {
                        let map_obj = mv
                            .get("assignments")
                            .and_then(|x| x.as_object())
                            .or_else(|| mv.as_object());
                        if let Some(obj) = map_obj {
                            for (k, v) in obj {
                                if let (Ok(idx), Some(did)) = (k.parse::<usize>(), v.as_str()) {
                                    if let Some(p) = papers.get(idx) {
                                        if valid_doms.contains(did) {
                                            assignments.insert(p.id.clone(), did.to_string());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let plan = AiDomainPlan {
        domains,
        assignments,
        updated_at: now_secs(),
    };
    save_ai_domains(app_data, &plan)?;
    Ok(plan)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn papers_here_that_cite_each_other_are_found_without_asking_anyone() {
        use crate::model::{Block, Unit};
        let dir = std::env::temp_dir().join(format!("openpaper-neighbours-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let lib = Library::open(dir.join("papers")).unwrap();
        let paper = |id: &str, title: &str, refs: &[&str]| {
            let unit = |id: u32, text: &str| Unit { id, sentences: vec![text.to_string()] };
            let mut blocks = vec![Block::Para { unit: unit(1, "We study robots.") }, Block::Heading { level: 2, unit: unit(2, "References") }];
            blocks.extend(refs.iter().enumerate().map(|(i, r)| Block::Para { unit: unit(3 + i as u32, r) }));
            let doc = crate::model::Doc { id: id.into(), title: title.into(), source: "x".into(), blocks, math: vec![], anchors: Default::default(), reader: 0, pictures: false };
            lib.save(&doc).unwrap();
        };
        paper("arxiv-2601.00001", "Counting Trials on Real Robots with Confidence", &["[1] A. Author. Something else entirely about cooking pasta. 2020."]);
        paper("zotero-aaaa1111", "Evaluating Generalist Policies across Many Arms", &["[1] B. Author. Counting trials on real robots with confidence. arXiv:2601.00001, 2026."]);
        paper("zotero-bbbb2222", "A Survey of Kitchen Assistants", &["[1] C. Author. Evaluating generalist policies across many arms. CoRL 2026."]);
        let near = |id: &str, others: &[&str]| neighbours(&dir, &lib, id, &others.iter().map(|s| s.to_string()).collect());
        let all = ["arxiv-2601.00001", "zotero-aaaa1111", "zotero-bbbb2222"];
        let mut got = near("zotero-aaaa1111", &all);
        got.sort_by(|a, b| a.doc_id.cmp(&b.doc_id));
        assert_eq!(got, [Neighbour { doc_id: "arxiv-2601.00001".into(), cited: true }, Neighbour { doc_id: "zotero-bbbb2222".into(), cited: false }]);
        assert_eq!(near("zotero-aaaa1111", &["zotero-bbbb2222"]).len(), 1, "only those asked for");
        assert!(near("arxiv-2601.00001", &["zotero-bbbb2222"]).is_empty() && near("gone", &all).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalizes_titles_and_extracts_arxiv_years() {
        assert_eq!(year_from_arxiv("1706.03762"), Some(2017));
        assert_eq!(year_from_arxiv("2503.11234"), Some(2025));
        assert_eq!(
            normalize_title("Attention Is All You Need!"),
            "attention is all you need"
        );
    }

    #[test]
    fn classifies_ai_subfields_accurately() {
        assert_eq!(
            classify_ai_subfield("3D Gaussian Splatting for Real-Time Radiance Field Rendering", &[], &[]),
            "3d"
        );
        assert_eq!(
            classify_ai_subfield("Attention Is All You Need", &[], &[]),
            "llm"
        );
        assert_eq!(
            classify_ai_subfield("FlashAttention: Fast and Memory-Efficient Exact Attention", &[], &[]),
            "efficiency"
        );
        assert_eq!(
            classify_ai_subfield("Denoising Diffusion Probabilistic Models", &[], &[]),
            "generative"
        );
    }

    #[test]
    fn persists_manual_edges_and_subfield_overrides() {
        let dir = std::env::temp_dir().join(format!("readdikulus-graph-ov-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        add_manual_edge(&dir, "p1", "p2").unwrap();
        set_subfield_override(&dir, "p1", "3d").unwrap();
        let ov = load_overrides(&dir);
        assert_eq!(ov.manual_edges, vec![("p1".into(), "p2".into())]);
        assert_eq!(ov.subfield_overrides.get("p1").map(|s| s.as_str()), Some("3d"));
        remove_manual_edge(&dir, "p1", "p2").unwrap();
        assert!(load_overrides(&dir).manual_edges.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cleans_dois_matches_titles_and_merges_editions() {
        assert_eq!(
            normalize_doi("https://doi.org/10.48550/arXiv.2308.04079."),
            Some("10.48550/arxiv.2308.04079".into())
        );
        assert_eq!(
            arxiv_from_doi("10.48550/arxiv.2308.04079v2"),
            Some("2308.04079".into())
        );
        assert!(titles_match(
            "3D Gaussian Splatting for Real-Time Radiance Field Rendering",
            "3D Gaussian Splatting for Real-Time Radiance Field Rendering (SIGGRAPH 2023)"
        ));
        let preprint = CachedWork {
            openalex_id: Some("https://openalex.org/W1".into()),
            referenced_works: vec!["https://openalex.org/W10".into()],
            cited_by_count: 5,
            found: true,
            ..Default::default()
        };
        let published = CachedWork {
            openalex_id: Some("https://openalex.org/W2".into()),
            referenced_works: vec!["https://openalex.org/W10".into(), "https://openalex.org/W20".into()],
            cited_by_count: 500,
            found: true,
            ..Default::default()
        };
        let merged = merge_cached_works(preprint, published);
        assert_eq!(merged.openalex_id.as_deref(), Some("https://openalex.org/W2"));
        assert_eq!(merged.alt_openalex_ids, vec!["https://openalex.org/W1".to_string()]);
        assert_eq!(merged.referenced_works.len(), 2);
    }

    #[test]
    fn classifier_handles_vision_transformers_plurals_and_brand_names() {
        let c = |t: &str| classify_ai_subfield(t, &[], &[]);
        assert_eq!(c("An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale"), "vision");
        assert_eq!(c("DINOv2: Learning Robust Visual Features without Supervision"), "vision");
        assert_eq!(c("Segment Anything"), "vision");
        assert_eq!(c("High-Resolution Image Synthesis with Latent Diffusion Models"), "generative");
        assert_eq!(c("NeRF: Representing Scenes as Neural Radiance Fields for View Synthesis"), "3d");
        assert_eq!(c("Proximal Policy Optimization Algorithms"), "rl_agent");
        assert_eq!(c("Are Emergent Abilities of LLMs a Mirage?"), "llm");
        assert_eq!(c("Qwen2.5 Technical Report"), "llm");
        assert_eq!(c("Adam: A Method for Stochastic Optimization"), "theory");
        assert_eq!(c("Improving Language Understanding by Generative Pre-Training"), "llm");
        assert_eq!(c("Understanding LSTM Networks"), "llm");
        assert_eq!(c("Robust Speech Recognition via Large-Scale Weak Supervision"), "audio_sci");
        // "edit" must not count as DiT, "organic" not as GAN.
        assert_eq!(c("Organic Chemistry Benchmarks"), "audio_sci");
        // OpenAlex's own subfield decides when the title says nothing.
        let input = ClassifyInput {
            title: "Bridging the Gap",
            tags: &[],
            topics: &[],
            oa_subfield: Some("Computer Vision and Pattern Recognition"),
            abstract_norm: "",
        };
        assert_eq!(classify_subfield(&input), "vision");
    }

    #[test]
    fn finds_reference_sections_and_matches_wrapped_titles() {
        assert!(is_refs_heading("7 References"));
        assert!(is_refs_heading("VII. REFERENCES"));
        assert!(is_refs_heading("참고문헌"));
        assert!(!is_refs_heading("Related Work"));
        assert!(is_appendix_heading("A Appendix: Proofs"));

        let text = "Abstract\nWe study depth.\n1 Introduction\nBody text.\nReferences\n[1] A. Vaswani et al. Attention is all you need. In NeurIPS, 2017.\n[2] K. He et al. Deep Residual Learning for Im-\nage Recognition. CVPR 2016. arXiv:1512.03385\n[3] R. Ranftl et al. Vision Trans-\nformers for Dense Prediction. ICCV 2021.\nAppendix\nA. Proof that Attention Is All You Need for Everything\n";
        let refs = finalize_refs(refs_from_text(text), 1);
        assert!(refs.has_refs);
        assert!(refs.arxiv_ids.contains(&"1512.03385".to_string()));
        assert!(refs.abstract_norm.starts_with("we study depth"));

        let keys: Vec<TitleKey> = [
            ("p1", "Attention Is All You Need"),
            ("p2", "Deep Residual Learning for Image Recognition"),
            ("p3", "Vision Transformers for Dense Prediction"),
            ("p4", "Masked Autoencoders Are Scalable Vision Learners"),
        ]
        .iter()
        .filter_map(|(id, t)| make_title_key(id, t))
        .collect();
        let mut prefix: HashMap<&[u8], Vec<usize>> = HashMap::new();
        for (k, key) in keys.iter().enumerate() {
            if key.squash.len() >= 20 {
                prefix.entry(&key.squash.as_bytes()[..10]).or_default().push(k);
            }
        }
        let ids: HashSet<&str> = match_titles_in_refs(&refs, &keys, &prefix)
            .into_iter()
            .map(|k| keys[k].id.as_str())
            .collect();
        assert_eq!(ids, ["p1", "p2", "p3"].into_iter().collect());
    }

    #[test]
    fn related_links_attach_isolated_papers_to_their_topic() {
        let node = |id: &str, title: &str, deg: usize| GraphNode {
            id: id.into(),
            title: title.into(),
            short_title: String::new(),
            year: None,
            arxiv_id: None,
            doi: None,
            zotero_key: None,
            collections: vec![],
            downloaded: false,
            subfield: "3d".into(),
            topics: vec![],
            oa_subfield: None,
            index_status: "indexed".into(),
            index_note: String::new(),
            in_degree: deg,
            out_degree: 0,
            role: String::new(),
            subfield_inferred: false,
        };
        let nodes = vec![
            node("a", "Gaussian Splatting for Dynamic Scenes", 0),
            node("b", "3D Gaussian Splatting for Real-Time Radiance Field Rendering", 2),
            node("c", "Proximal Policy Optimization Algorithms", 1),
            node("d", "Speech Recognition with Transducers", 1),
        ];
        let rel = related_links(&nodes);
        assert_eq!(rel.len(), 1);
        assert_eq!((rel[0].source.as_str(), rel[0].target.as_str()), ("a", "b"));
    }

}
