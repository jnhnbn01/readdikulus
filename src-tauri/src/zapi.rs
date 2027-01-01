//! Requests to Zotero's Web API. Every one goes through here, so that each of them waits when Zotero asks for it, is
//! made again when the connection or Zotero stumbles, and never takes half an answer for a whole one.
//!
//! Making a request again is safe because every change names the version it was made on, or the key of what it makes:
//! when the first one did arrive and only its reply got lost, the second is refused as [`PushError::AlreadySent`], and
//! whoever asked compares what is there with what was sent.

use reqwest::blocking::{Client, RequestBuilder, Response};
use serde_json::Value;
use std::collections::HashMap;
use std::io::Read;
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Zotero takes this many items in one request.
pub const BATCH: usize = 50;
/// A pause up to this long is waited out; after a longer one the change is left for later.
const PATIENCE: Duration = Duration::from_secs(10);
const TRIES: u32 = 4;
/// Requests on their way at the same time.
const AT_ONCE: usize = 6;

/// Why something did not go through.
#[derive(Debug, PartialEq, Clone)]
pub enum PushError {
    /// It does not exist there (any more).
    Gone,
    /// It has another version there than the one this was made on. Also when it arrived before, but not its reply.
    AlreadySent,
    /// Zotero does not take this one; others can still go through.
    Refused(String),
    /// Offline, signed out, or Zotero is busy: nothing else will go through now either.
    Stop(String),
}

impl PushError {
    pub fn message(self) -> String {
        match self {
            Self::Gone => zotero_error(404, ""),
            Self::AlreadySent => zotero_error(412, ""),
            Self::Refused(m) | Self::Stop(m) => m,
        }
    }
}

impl From<PushError> for String {
    fn from(e: PushError) -> String {
        e.message()
    }
}

pub fn zotero_error(status: u16, body: &str) -> String {
    let detail: String = body.trim().chars().take(180).collect();
    let suffix = if detail.is_empty() { String::new() } else { format!(": {detail}") };
    match status {
        401 | 403 => format!("Zotero rejected the API key or lacks permission. Check Zotero settings{suffix}"),
        404 => format!("The Zotero item or user was not found{suffix}"),
        409 | 412 => format!("Zotero sync conflict. Try syncing again{suffix}"),
        429 => format!("Zotero rate limit was reached. Wait a moment and try again{suffix}"),
        _ => format!("Zotero request failed (HTTP {status}){suffix}"),
    }
}

pub fn push_error(code: u16, body: &str) -> PushError {
    let msg = zotero_error(code, body);
    match code {
        404 => PushError::Gone,
        412 => PushError::AlreadySent,
        400 | 413 | 422 | 428 => PushError::Refused(msg),
        _ => PushError::Stop(msg),
    }
}

/// An answer that arrived whole.
#[derive(Debug)]
pub struct Reply {
    pub code: u16,
    /// The library's version, or the item's for a single one.
    pub version: Option<u64>,
    pub total: Option<usize>,
    pub body: String,
}

impl Reply {
    pub fn json(&self) -> Result<Value, PushError> {
        serde_json::from_str(&self.body).map_err(|_| PushError::Stop("Couldn't read Zotero's answer. Check your connection".into()))
    }
}

/// A list, complete.
pub struct Listing {
    pub items: Vec<Value>,
    /// The version of the library it was read at.
    pub version: Option<u64>,
}

/// Reads an answer to its end, unpacking it. An error when it breaks off.
fn read(r: Response) -> Result<Reply, ()> {
    let number = |name: &str| r.headers().get(name).and_then(|h| h.to_str().ok()).and_then(|s| s.trim().parse::<u64>().ok());
    let (code, version, total) = (r.status().as_u16(), number("Last-Modified-Version"), number("Total-Results").map(|n| n as usize));
    let gzip = r.headers().get(reqwest::header::CONTENT_ENCODING).and_then(|v| v.to_str().ok()).is_some_and(|v| v.to_ascii_lowercase().contains("gzip"));
    let bytes = r.bytes().map_err(|_| ())?;
    let body = if gzip && !bytes.is_empty() {
        let mut out = Vec::new();
        flate2::read::GzDecoder::new(&bytes[..]).read_to_end(&mut out).map_err(|_| ())?;
        out
    } else {
        bytes.to_vec()
    };
    Ok(Reply { code, version, total, body: String::from_utf8_lossy(&body).into_owned() })
}

fn nap(time: Duration) {
    std::thread::sleep(if cfg!(test) { time / 500 } else { time });
}

/// Until when Zotero asked for quiet, by account.
fn pauses() -> &'static Mutex<HashMap<String, Instant>> {
    static PAUSES: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    PAUSES.get_or_init(Default::default)
}

/// A place among the requests that are on their way.
struct Slot;
static ON_THE_WAY: (Mutex<usize>, Condvar) = (Mutex::new(0), Condvar::new());
impl Slot {
    fn take() -> Self {
        let mut n = ON_THE_WAY.0.lock().unwrap_or_else(|e| e.into_inner());
        while *n >= AT_ONCE {
            n = ON_THE_WAY.1.wait(n).unwrap_or_else(|e| e.into_inner());
        }
        *n += 1;
        Slot
    }
}
impl Drop for Slot {
    fn drop(&mut self) {
        *ON_THE_WAY.0.lock().unwrap_or_else(|e| e.into_inner()) -= 1;
        ON_THE_WAY.1.notify_one();
    }
}

/// The library of one account.
#[derive(Clone)]
pub struct Api {
    http: Client,
    root: String,
    key: String,
}

impl Api {
    pub fn new(http: Client, base: &str, user_id: &str, key: &str) -> Self {
        Self { http, root: format!("{base}/users/{user_id}"), key: key.to_string() }
    }

    /// Who the key belongs to and what it may do.
    pub fn key_info(http: Client, base: &str, key: &str) -> Result<Value, PushError> {
        let api = Self { http, root: base.to_string(), key: key.to_string() };
        api.ask(api.get(&format!("keys/{key}")))?.json()
    }

    pub fn get(&self, path: &str) -> RequestBuilder {
        self.http.get(format!("{}/{path}", self.root)).header(reqwest::header::ACCEPT_ENCODING, "gzip")
    }

    pub fn post(&self, path: &str, body: &Value) -> RequestBuilder {
        self.http.post(format!("{}/{path}", self.root)).header(reqwest::header::CONTENT_TYPE, "application/json").body(body.to_string())
    }

    pub fn post_form(&self, path: &str, form: String) -> RequestBuilder {
        self.http.post(format!("{}/{path}", self.root)).header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded").body(form)
    }

    fn wait_turn(&self) -> Result<(), PushError> {
        let until = pauses().lock().unwrap_or_else(|e| e.into_inner()).get(&self.root).copied();
        let Some(left) = until.and_then(|t| t.checked_duration_since(Instant::now())) else { return Ok(()) };
        if left > PATIENCE {
            return Err(PushError::Stop(zotero_error(429, "")));
        }
        nap(left);
        Ok(())
    }

    fn pause(&self, time: Duration) {
        let until = Instant::now() + time.min(Duration::from_secs(600));
        let mut all = pauses().lock().unwrap_or_else(|e| e.into_inner());
        let now = all.entry(self.root.clone()).or_insert(until);
        *now = (*now).max(until);
    }

    /// Sends a request until there is a definite answer to it, whatever that is.
    pub fn send(&self, req: RequestBuilder) -> Result<Reply, PushError> {
        let unreachable = || PushError::Stop("Couldn't reach Zotero. Check your connection".into());
        let request = req.header("Zotero-API-Version", "3").header("Zotero-API-Key", &self.key).build().map_err(|_| unreachable())?;
        let reads = request.method() == reqwest::Method::GET;
        for attempt in 1.. {
            self.wait_turn()?;
            let last = attempt >= TRIES;
            let soon = Duration::from_millis(300 * 3u64.pow(attempt - 1));
            let once = request.try_clone().ok_or_else(unreachable)?;
            let sent = {
                let _slot = Slot::take();
                self.http.execute(once)
            };
            let answer = match sent {
                // It has waited long enough already, or there is no way to Zotero at all.
                Err(e) if e.is_timeout() && (!reads || attempt > 1) || e.is_connect() && attempt > 1 => return Err(unreachable()),
                Err(_) => Err(()),
                Ok(r) => {
                    let seconds = |name: &str| r.headers().get(name).and_then(|h| h.to_str().ok()).and_then(|s| s.trim().parse::<u64>().ok()).map(Duration::from_secs);
                    // A wish for fewer requests, not a refusal: the next ones come later, but they come.
                    if let Some(quiet) = seconds("Backoff") {
                        self.pause(quiet.min(PATIENCE));
                    }
                    let wait = seconds("Retry-After");
                    read(r).map(|r| (r, wait))
                }
            };
            match answer {
                // Cut off on the way there or back.
                Err(()) if last => return Err(unreachable()),
                Err(()) => nap(soon),
                Ok((r, wait)) => match r.code {
                    429 | 503 => {
                        let wait = wait.unwrap_or(soon);
                        if last || wait > PATIENCE {
                            self.pause(wait);
                            return Err(push_error(r.code, ""));
                        }
                        nap(wait);
                    }
                    // 409: the library is being written to by someone else.
                    408 | 409 | 500 | 502 | 504 if !last => nap(soon),
                    408 | 409 | 500 | 502 | 504 => return Err(push_error(r.code, "")),
                    _ => return Ok(r),
                },
            }
        }
        unreachable!()
    }

    /// Sends a request that should go through.
    pub fn ask(&self, req: RequestBuilder) -> Result<Reply, PushError> {
        let r = self.send(req)?;
        if (200..300).contains(&r.code) { Ok(r) } else { Err(push_error(r.code, &r.body)) }
    }

    /// Reads a list to its end. One that changes meanwhile is read again: its pages would not fit together, and what
    /// is missing from it would look deleted.
    pub fn list(&self, path: &str) -> Result<Listing, PushError> {
        self.list_since(path, None)?.ok_or(PushError::AlreadySent)
    }

    /// The same, or `None` when nothing in the library changed since this version.
    pub fn list_since(&self, path: &str, known: Option<u64>) -> Result<Option<Listing>, PushError> {
        let join = if path.contains('?') { '&' } else { '?' };
        for _ in 0..4 {
            let mut items: Vec<Value> = Vec::new();
            let mut version = None;
            let whole = loop {
                let mut req = self.get(&format!("{path}{join}limit=100&start={}", items.len()));
                if let Some(v) = known.filter(|_| items.is_empty()) {
                    req = req.header("If-Modified-Since-Version", v.to_string());
                }
                let r = self.send(req)?;
                match r.code {
                    304 => return Ok(None),
                    200..=299 => {}
                    code => return Err(push_error(code, &r.body)),
                }
                let Value::Array(page) = r.json()? else {
                    return Err(PushError::Stop("Couldn't read Zotero's answer. Check your connection".into()));
                };
                if !items.is_empty() && version != r.version {
                    break false;
                }
                version = r.version;
                let n = page.len();
                items.extend(page);
                match r.total {
                    Some(t) if items.len() >= t => break true,
                    Some(_) if n == 0 => break false,
                    None if n < 100 => break true,
                    _ => {}
                }
            };
            if whole {
                return Ok(Some(Listing { items, version }));
            }
        }
        Err(PushError::AlreadySent)
    }

    /// An item or collection (`collections/KEY`), or `None` when it is gone or in the trash.
    pub fn object(&self, path: &str) -> Result<Option<Value>, PushError> {
        match self.ask(self.get(path)) {
            Ok(r) => r.json().map(|v| Some(v).filter(|v| !in_trash(v))),
            Err(PushError::Gone) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Changes these fields of an object that is at `version`. Returns its new version.
    pub fn patch(&self, path: &str, version: u64, fields: &Value) -> Result<u64, PushError> {
        let r = self.ask(
            self.http
                .patch(format!("{}/{path}", self.root))
                .header("If-Unmodified-Since-Version", version.to_string())
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(fields.to_string()),
        )?;
        Ok(r.version.unwrap_or(version + 1))
    }

    /// Deletes an object that is at `version`, for good.
    pub fn delete(&self, path: &str, version: u64) -> Result<(), PushError> {
        self.ask(self.http.delete(format!("{}/{path}", self.root)).header("If-Unmodified-Since-Version", version.to_string())).map(|_| ())
    }

    /// Makes or changes up to [`BATCH`] items at once. Each has its `key`, and the `version` it is changed from (0 for
    /// a new one); fields that aren't named stay as they are. Every one has an outcome of its own: key and version.
    pub fn write(&self, items: &[Value]) -> Result<Vec<Result<(String, u64), PushError>>, PushError> {
        if items.is_empty() {
            return Ok(Vec::new());
        }
        let r = match self.ask(self.post("items", &Value::Array(items.to_vec()))) {
            // Too much at once, or one of them spoils it for all.
            Err(PushError::Refused(_)) if items.len() > 1 => {
                let mut out = Vec::new();
                for half in items.chunks(items.len().div_ceil(2)) {
                    out.extend(self.write(half)?);
                }
                return Ok(out);
            }
            Err(e @ (PushError::Refused(_) | PushError::AlreadySent)) => return Ok(vec![Err(e)]),
            // The library itself is not there.
            Err(PushError::Gone) => return Err(PushError::Stop(zotero_error(404, ""))),
            r => r?,
        };
        let v = r.json()?;
        Ok(items
            .iter()
            .enumerate()
            .map(|(i, sent)| {
                let i = i.to_string();
                let key = |v: &Value| v["key"].as_str().or_else(|| v.as_str()).or_else(|| sent["key"].as_str()).unwrap_or_default().to_string();
                let now = |v: &Value| v["version"].as_u64().or_else(|| v["data"]["version"].as_u64()).or(r.version).unwrap_or(1);
                if !v["successful"][&i].is_null() {
                    return Ok((key(&v["successful"][&i]), now(&v["successful"][&i])));
                }
                if !v["success"][&i].is_null() {
                    return Ok((key(&v["success"][&i]), r.version.unwrap_or(1)));
                }
                if !v["unchanged"][&i].is_null() {
                    return Ok((key(&v["unchanged"][&i]), sent["version"].as_u64().unwrap_or(0)));
                }
                let why = &v["failed"][&i];
                match why["code"].as_u64() {
                    Some(code) => Err(match push_error(code as u16, why["message"].as_str().unwrap_or_default()) {
                        // It is about this one only, such as an item that it belongs to and that isn't there.
                        PushError::Stop(m) if matches!(code, 401 | 403 | 409) => PushError::Refused(m),
                        e => e,
                    }),
                    None => Err(PushError::Stop("Couldn't read Zotero's answer. Check your connection".into())),
                }
            })
            .collect())
    }

    /// Changes up to [`BATCH`] items that are there, each given as for [`Self::write`]. Their outcome is their new version.
    pub fn update(&self, items: &[Value]) -> Result<Vec<Result<u64, PushError>>, PushError> {
        let alone = |item: &Value| {
            let mut fields = item.clone();
            let (key, version) = (item["key"].as_str().unwrap_or_default(), version_of(item));
            if let Some(f) = fields.as_object_mut() {
                f.remove("key");
                f.remove("version");
            }
            match self.patch(&format!("items/{key}"), version, &fields) {
                Err(e @ PushError::Stop(_)) => Err(e),
                done => Ok(done),
            }
        };
        if let [one] = items {
            return Ok(vec![alone(one)?]);
        }
        self.write(items)?
            .into_iter()
            .zip(items)
            .map(|(done, item)| match done {
                Err(PushError::Refused(_)) => alone(item),
                Err(e @ PushError::Stop(_)) => Err(e),
                done => Ok(done.map(|(_, version)| version)),
            })
            .collect()
    }

    /// Deletes an object for good, whatever its version. One that isn't there is no error.
    pub fn erase(&self, path: &str) -> Result<(), PushError> {
        for _ in 0..5 {
            let r = match self.ask(self.get(path)) {
                Err(PushError::Gone) => return Ok(()),
                r => r?,
            };
            match self.delete(path, version_of(&r.json()?)) {
                Err(PushError::AlreadySent) => {}
                Ok(()) | Err(PushError::Gone) => return Ok(()),
                Err(e) => return Err(e),
            }
        }
        Err(PushError::AlreadySent)
    }

    /// The items with these keys that are there and not in the trash.
    pub fn items(&self, keys: &[String]) -> Result<Vec<Value>, PushError> {
        let mut out = Vec::new();
        for some in keys.chunks(BATCH) {
            let r = self.ask(self.get(&format!("items?limit={BATCH}&itemKey={}", some.join(","))))?;
            let Value::Array(all) = r.json()? else {
                return Err(PushError::Stop("Couldn't read Zotero's answer. Check your connection".into()));
            };
            out.extend(all.into_iter().filter(|v| !in_trash(v)));
        }
        Ok(out)
    }

    /// Whether Zotero answers at all, found out quickly.
    pub fn reachable(http: &Client, base: &str) -> bool {
        http.get(format!("{base}/")).timeout(Duration::from_secs(6)).send().is_ok()
    }
}

pub fn in_trash(item: &Value) -> bool {
    item["data"]["deleted"] == 1 || item["data"]["deleted"] == true
}

/// The version of an object as Zotero gives it.
pub fn version_of(v: &Value) -> u64 {
    v["version"].as_u64().or_else(|| v["data"]["version"].as_u64()).unwrap_or(0)
}

/// Changes an object as `change` says for what it is now, until that is there: when it was changed meanwhile, `change` is
/// asked again. `None` from it means that there is nothing (more) to change. Returns the object as it is then.
pub fn change(api: &Api, path: &str, mut change: impl FnMut(&Value) -> Result<Option<Value>, PushError>) -> Result<Value, PushError> {
    for _ in 0..5 {
        let r = api.ask(api.get(path))?;
        let mut now = r.json()?;
        let Some(fields) = change(&now)? else { return Ok(now) };
        match api.patch(path, version_of(&now), &fields) {
            Ok(version) => {
                for (k, v) in fields.as_object().into_iter().flatten() {
                    now["data"][k] = v.clone();
                }
                now["version"] = version.into();
                now["data"]["version"] = version.into();
                return Ok(now);
            }
            Err(PushError::AlreadySent) => {}
            Err(e) => return Err(e),
        }
    }
    Err(PushError::AlreadySent)
}

/// What became of many items that were to be changed.
#[derive(Default)]
pub struct Changed {
    /// As they are now, whether there was something to change or not.
    pub items: Vec<Value>,
    /// Keys that are not there any more.
    pub gone: Vec<String>,
    pub refused: Vec<(String, PushError)>,
}

/// The same for many items, in as few requests as possible. One that can't be changed doesn't hold up the others; an
/// error means that nothing more goes through now.
pub fn change_all(api: &Api, keys: &[String], mut change: impl FnMut(&Value) -> Option<Value>) -> Result<Changed, PushError> {
    let mut out = Changed::default();
    let mut left = keys.to_vec();
    for round in 0..5 {
        let mut again = Vec::new();
        for some in left.chunks(BATCH) {
            let r = api.ask(api.get(&format!("items?limit={BATCH}&itemKey={}", some.join(","))))?;
            let Value::Array(now) = r.json()? else {
                return Err(PushError::Stop("Couldn't read Zotero's answer. Check your connection".into()));
            };
            out.gone.extend(some.iter().filter(|k| !now.iter().any(|v| v["key"] == k.as_str())).cloned());
            let (mut sent, mut objects) = (Vec::new(), Vec::new());
            for v in now {
                match change(&v) {
                    None => out.items.push(v),
                    Some(mut fields) => {
                        fields["key"] = v["key"].clone();
                        fields["version"] = version_of(&v).into();
                        objects.push(fields);
                        sent.push(v);
                    }
                }
            }
            for ((mut v, fields), done) in sent.into_iter().zip(&objects).zip(api.update(&objects)?) {
                let key = v["key"].as_str().unwrap_or_default().to_string();
                match done {
                    Ok(version) => {
                        for (k, f) in fields.as_object().into_iter().flatten().filter(|(k, _)| *k != "version") {
                            v["data"][k] = f.clone();
                        }
                        v["version"] = version.into();
                        v["data"]["version"] = version.into();
                        out.items.push(v);
                    }
                    Err(PushError::AlreadySent) if round < 4 => again.push(key),
                    Err(PushError::Gone) => out.gone.push(key),
                    Err(e) => out.refused.push((key, e)),
                }
            }
        }
        if again.is_empty() {
            break;
        }
        left = again;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Against Zotero itself, with the library its documentation uses. Only reads.
    #[test]
    #[ignore = "asks Zotero"]
    fn live_lists_are_whole() {
        let http = Client::builder().user_agent("openpaper-test").timeout(Duration::from_secs(30)).build().unwrap();
        let api = Api::new(http, "https://api.zotero.org", "475425", "");
        let all = api.list("collections").unwrap();
        let total = api.ask(api.get("collections?limit=1")).unwrap().total;
        assert_eq!(Some(all.items.len()), total);
        assert!(all.version.is_some());
        assert!(api.list_since("collections", all.version).unwrap().is_none(), "nothing changed since");
        let some = api.ask(api.get("items/top?limit=3")).unwrap().json().unwrap();
        let keys: Vec<String> = some.as_array().unwrap().iter().map(|i| i["key"].as_str().unwrap().to_string()).collect();
        let mut found: Vec<String> = api.items(&keys).unwrap().iter().map(|i| i["key"].as_str().unwrap().to_string()).collect();
        found.sort();
        let mut asked = keys.clone();
        asked.sort();
        assert_eq!(found, asked);
        assert!(api.items(&["ZZZZZZZZ".into()]).unwrap().is_empty());
        assert_eq!(api.ask(api.get("items/ZZZZZZZZ")).unwrap_err(), PushError::Gone);
        assert_eq!(api.list("items/ZZZZZZZZ/children").err(), Some(PushError::Gone));
        let children = api.list(&format!("items/{}/children?itemType=attachment", keys[0])).unwrap();
        assert!(api.list_since(&format!("items/{}/children?itemType=attachment", keys[0]), children.version).unwrap().is_none());
    }
}
