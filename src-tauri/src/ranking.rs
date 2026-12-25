//! University rankings in AI, from the public data of CSRankings (csrankings.org, CC BY-NC-ND 4.0).
//!
//! The files are read from the site itself and only the AI venues are kept. The ranking is worked out in the
//! interface, so changing a filter needs no request. Nothing of the data ships with the app: a copy stays in the
//! app's folder, so the screen opens at once and offline, and is checked against the site once a day.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const SITE: &str = "https://csrankings.org";
const PAPERS: &str = "generated-author-info.csv";
const PEOPLE: &str = "csrankings.csv";
const PLACES: &str = "institutions.csv";
const CACHE_FILE: &str = "csrankings-ai.json";
/// Raised when what is kept changes, so that an older copy is read again.
const FORMAT: u32 = 1;
const FRESH_SECS: u64 = 24 * 60 * 60;
const MAX_BODY: u64 = 80 * 1024 * 1024;

/// The conferences CSRankings counts as AI. A row names its venue by its place here; the interface has the same list.
pub const VENUES: [&str; 14] = [
    "aaai", "ijcai", "cvpr", "eccv", "iccv", "icml", "iclr", "nips", "kdd", "acl", "emnlp", "naacl", "sigir", "www",
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub name: String,
    pub region: String,
    pub country: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Person {
    pub name: String,
    /// Index into `places`.
    pub place: usize,
    pub url: String,
    pub scholar: String,
}

/// Person, venue, year, papers, and papers divided by their number of authors.
type Row = (usize, usize, u16, u32, f64);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RankingData {
    format: u32,
    etag: String,
    checked_at: u64,
    /// When the site last rebuilt its counts, as an HTTP date.
    pub updated: String,
    pub places: Vec<Place>,
    pub people: Vec<Person>,
    pub rows: Vec<Row>,
    /// The site could not be reached, and this is the copy from before.
    #[serde(default)]
    pub offline: bool,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// The fields of one CSV line. No field in these files holds a line break.
fn fields(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                cur.push('"');
                chars.next();
            }
            '"' => quoted = !quoted,
            ',' if !quoted => out.push(std::mem::take(&mut cur)),
            _ => cur.push(c),
        }
    }
    out.push(cur);
    out
}

/// The rows of a CSV file, holding only the wanted columns, found by name.
fn table<'a, const N: usize>(text: &'a str, want: [&str; N]) -> Result<impl Iterator<Item = [String; N]> + 'a, String> {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    let head = fields(lines.next().unwrap_or(""));
    let mut at = [0usize; N];
    for (slot, name) in at.iter_mut().zip(want) {
        *slot = head.iter().position(|h| h.trim() == name).ok_or("Couldn't read the CSRankings data")?;
    }
    Ok(lines.filter(|l| !l.is_empty()).map(move |l| {
        let mut f = fields(l);
        at.map(|i| f.get_mut(i).map(std::mem::take).unwrap_or_default().trim().to_string())
    }))
}

/// "Jane Doe [Tech]" is Jane Doe with a note.
fn without_note(name: &str) -> &str {
    match name.rfind(" [") {
        Some(i) if name.ends_with(']') => name[..i].trim_end(),
        _ => name,
    }
}

fn web(url: &str) -> String {
    if url.starts_with("https://") || url.starts_with("http://") { url.to_string() } else { String::new() }
}

fn build(papers: &str, people: &str, places: &str) -> Result<RankingData, String> {
    let mut known: HashMap<String, Place> = HashMap::new();
    for [name, region, country, url] in table(places, ["institution", "region", "countryabbrv", "homepage"])? {
        known.insert(name.clone(), Place { name, region, country, url: web(&url) });
    }
    let mut links: HashMap<String, (String, String)> = HashMap::new();
    for [name, url, scholar] in table(people, ["name", "homepage", "scholarid"])? {
        let scholar = if scholar == "NOSCHOLARPAGE" { String::new() } else { scholar };
        links.insert(without_note(&name).to_string(), (web(&url), scholar));
    }

    let mut out = RankingData {
        format: FORMAT,
        etag: String::new(),
        checked_at: 0,
        updated: String::new(),
        places: Vec::new(),
        people: Vec::new(),
        rows: Vec::new(),
        offline: false,
    };
    let mut place_at: HashMap<String, usize> = HashMap::new();
    let mut person_at: HashMap<(String, usize), usize> = HashMap::new();
    for [name, dept, area, count, adjusted, year] in
        table(papers, ["name", "dept", "area", "count", "adjustedcount", "year"])?
    {
        let Some(venue) = VENUES.iter().position(|v| *v == area) else { continue };
        let (Ok(count), Ok(adjusted), Ok(year)) = (count.parse::<f64>(), adjusted.parse::<f64>(), year.parse::<u16>()) else {
            continue;
        };
        let place = *place_at.entry(dept).or_insert_with_key(|dept| {
            out.places.push(known.get(dept).cloned().unwrap_or_else(|| Place {
                name: dept.clone(),
                region: String::new(),
                country: String::new(),
                url: String::new(),
            }));
            out.places.len() - 1
        });
        let person = *person_at.entry((name, place)).or_insert_with_key(|(name, place)| {
            let (url, scholar) = links.get(name).cloned().unwrap_or_default();
            out.people.push(Person { name: name.clone(), place: *place, url, scholar });
            out.people.len() - 1
        });
        out.rows.push((person, venue, year, count as u32, adjusted));
    }
    if out.rows.is_empty() {
        return Err("Couldn't read the CSRankings data".into());
    }
    Ok(out)
}

struct Fetched {
    body: String,
    etag: String,
    modified: String,
}

/// A file from the site, or `None` when it is still the one with this etag.
fn get(client: &reqwest::blocking::Client, file: &str, etag: &str) -> Result<Option<Fetched>, String> {
    let offline = |_| "Couldn't reach csrankings.org. Check your connection".to_string();
    let mut req = client.get(format!("{SITE}/{file}")).header("Accept-Encoding", "gzip");
    if !etag.is_empty() {
        req = req.header("If-None-Match", etag);
    }
    let resp = req.send().map_err(offline)?;
    if resp.status() == reqwest::StatusCode::NOT_MODIFIED {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err("csrankings.org didn't return its data. Try again later".into());
    }
    let header = |name: &str| resp.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let (etag, modified, gzip) = (header("etag"), header("last-modified"), header("content-encoding").contains("gzip"));
    let mut bytes = Vec::new();
    let read = if gzip {
        flate2::read::GzDecoder::new(resp).take(MAX_BODY).read_to_end(&mut bytes)
    } else {
        resp.take(MAX_BODY).read_to_end(&mut bytes)
    };
    read.map_err(|_| "Couldn't reach csrankings.org. Check your connection".to_string())?;
    Ok(Some(Fetched { body: String::from_utf8_lossy(&bytes).into_owned(), etag, modified }))
}

/// The site's data now, or `None` when `etag` still names it.
fn download(etag: &str) -> Result<Option<RankingData>, String> {
    let client = reqwest::blocking::Client::builder()
        .user_agent(concat!("Readdikulus/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(90))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()
        .map_err(|_| "Couldn't reach csrankings.org. Check your connection".to_string())?;
    let Some(papers) = get(&client, PAPERS, etag)? else { return Ok(None) };
    let (people, places) = std::thread::scope(|s| {
        let people = s.spawn(|| get(&client, PEOPLE, ""));
        let places = get(&client, PLACES, "");
        (people.join().unwrap_or_else(|_| Err("Couldn't read the CSRankings data".into())), places)
    });
    let body = |f: Option<Fetched>| f.map(|f| f.body).unwrap_or_default();
    let mut data = build(&papers.body, &body(people?), &body(places?))?;
    data.etag = papers.etag;
    data.updated = papers.modified;
    Ok(Some(data))
}

fn save(path: &Path, data: &RankingData) {
    // Only a copy: without it the next start reads the site again.
    if let Ok(bytes) = serde_json::to_vec(data) {
        let tmp = path.with_extension("tmp");
        let _ = std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, path));
    }
}

pub fn fetch(app_data: &Path, force: bool) -> Result<RankingData, String> {
    let path = app_data.join(CACHE_FILE);
    let kept = std::fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<RankingData>(&b).ok())
        .filter(|d| d.format == FORMAT);
    let now = now_secs();
    if let Some(d) = &kept {
        if !force && now.saturating_sub(d.checked_at) < FRESH_SECS {
            return Ok(kept.unwrap());
        }
    }
    match download(kept.as_ref().map_or("", |d| &d.etag)) {
        Ok(fresh) => {
            let mut data = fresh.or(kept).ok_or("Couldn't read the CSRankings data")?;
            data.checked_at = now;
            save(&path, &data);
            Ok(data)
        }
        Err(e) => kept.map(|d| RankingData { offline: true, ..d }).ok_or(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLACES: &str = "institution,region,countryabbrv,homepage\nKAIST,asia,kr,https://cs.kaist.ac.kr\n\"Univ. of A, B\",europe,de,javascript:x\n";
    const PEOPLE: &str = "name,affiliation,homepage,scholarid,orcid\nAda Kim 0001,KAIST,https://ada.kr,abcAAAAJ,\nBo Li [Tech],\"Univ. of A, B\",http://bo.de,NOSCHOLARPAGE,\n";
    const PAPERS: &str = "\"name\",\"dept\",\"area\",\"count\",\"adjustedcount\",\"year\"\nAda Kim 0001,KAIST,nips,2.0,0.75,2024\nAda Kim 0001,KAIST,sosp,1.0,0.5,2024\nBo Li,\"Univ. of A, B\",cvpr,1.0,0.2,2020\nCy,Nowhere,acl,1.0,1.0,2021\n";

    #[test]
    fn keeps_only_ai_venues_and_joins_people_and_places() {
        let d = build(PAPERS, PEOPLE, PLACES).unwrap();
        assert_eq!(d.rows, vec![(0, 7, 2024, 2, 0.75), (1, 2, 2020, 1, 0.2), (2, 9, 2021, 1, 1.0)]);
        assert_eq!(d.places[0].country, "kr");
        assert_eq!((d.places[1].name.as_str(), d.places[1].url.as_str()), ("Univ. of A, B", ""));
        assert_eq!(d.places[2].region, "", "an institution the site has no country for is kept");
        assert_eq!((d.people[0].url.as_str(), d.people[0].scholar.as_str()), ("https://ada.kr", "abcAAAAJ"));
        assert_eq!((d.people[1].url.as_str(), d.people[1].scholar.as_str()), ("http://bo.de", ""));
    }

    #[test]
    fn a_page_that_is_not_the_data_is_an_error() {
        assert!(build("<!DOCTYPE html>\n<html>", PEOPLE, PLACES).is_err());
        assert!(build("name,dept,area,count,adjustedcount,year\n", PEOPLE, PLACES).is_err());
    }

    #[test]
    fn a_fresh_copy_is_used_without_asking_the_site() {
        let dir = std::env::temp_dir().join(format!("rd-ranking-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut d = build(PAPERS, PEOPLE, PLACES).unwrap();
        d.checked_at = now_secs();
        save(&dir.join(CACHE_FILE), &d);
        let got = fetch(&dir, false).unwrap();
        assert_eq!((got.rows, got.offline), (d.rows, false));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Run by hand: `RANKING_OUT=dir cargo test --lib ranking -- --ignored`.
    #[test]
    #[ignore = "reads csrankings.org"]
    fn reads_the_site() {
        let dir = std::path::PathBuf::from(std::env::var("RANKING_OUT").expect("RANKING_OUT"));
        let d = fetch(&dir, true).unwrap();
        assert!(d.rows.len() > 100_000 && d.places.len() > 400 && !d.updated.is_empty() && !d.offline);
        // The second time only the etag is compared.
        assert_eq!(fetch(&dir, true).unwrap().rows.len(), d.rows.len());
    }
}
