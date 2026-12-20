//! Local ledger of AI calls: which paper and feature each call served, the model that answered,
//! how long it took, and an estimate of the tokens it used. CLI backends report no token counts,
//! so every figure here is an estimate from the text sent and received (labelled "≈" in the UI).
//!
//! Commands tag the calls they make with [`scope`]; every backend call is measured once, at the
//! backend that actually answered (a backup chain is not counted twice).

use serde::{Deserialize, Serialize};
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

/// Entries kept on disk; older ones still count in the totals.
const KEEP_ENTRIES: usize = 600;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Milliseconds since the Unix epoch, when the call finished.
    pub at: u64,
    pub doc: Option<String>,
    /// The feature: `translate`, `ask`, `summary`, `gloss`, `artifact`, `roadmap`, `compare`, …
    pub kind: String,
    pub model: String,
    pub tokens_in: u64,
    pub tokens_out: u64,
    pub ms: u64,
    pub ok: bool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub calls: u64,
    pub tokens_in: u64,
    pub tokens_out: u64,
}

impl Totals {
    fn add(&mut self, e: &Entry) {
        self.calls += 1;
        self.tokens_in += e.tokens_in;
        self.tokens_out += e.tokens_out;
    }
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ledger {
    entries: Vec<Entry>,
    by_model: BTreeMap<String, Totals>,
    by_doc: BTreeMap<String, Totals>,
    #[serde(default)]
    by_kind: BTreeMap<String, Totals>,
}

/// What the UI shows: this run, all time, and one paper.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub session: Totals,
    pub all_time: Totals,
    pub by_model: BTreeMap<String, Totals>,
    pub by_kind: BTreeMap<String, Totals>,
    pub doc: Option<Totals>,
    /// Newest first: the paper's calls when a paper is given, else every recent call.
    pub recent: Vec<Entry>,
}

struct Store {
    path: Option<PathBuf>,
    ledger: Ledger,
    session: Totals,
}

fn store() -> &'static Mutex<Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE.get_or_init(|| {
        Mutex::new(Store { path: None, ledger: Ledger::default(), session: Totals::default() })
    })
}

fn lock() -> std::sync::MutexGuard<'static, Store> {
    store().lock().unwrap_or_else(|e| e.into_inner())
}

/// Loads the ledger kept in the app data folder.
pub fn init(app_data: &std::path::Path) {
    let path = app_data.join("usage.json");
    let ledger = std::fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Ledger>(&b).ok())
        .unwrap_or_default();
    let mut s = lock();
    s.path = Some(path);
    s.ledger = ledger;
}

thread_local! {
    static TAG: RefCell<Option<(Option<String>, &'static str)>> = const { RefCell::new(None) };
    static METERING: Cell<bool> = const { Cell::new(false) };
}

/// Tags the AI calls made on this thread until the guard drops.
pub struct Scope(Option<(Option<String>, &'static str)>);

pub fn scope(doc: Option<&str>, kind: &'static str) -> Scope {
    let prev = TAG.with(|t| t.replace(Some((doc.map(str::to_string), kind))));
    Scope(prev)
}

impl Drop for Scope {
    fn drop(&mut self) {
        let prev = self.0.take();
        TAG.with(|t| *t.borrow_mut() = prev);
    }
}

/// Rough token count: about four characters per token for Latin text, about one per character
/// for Korean, Japanese and Chinese.
pub fn estimate_tokens(text: &str) -> u64 {
    let mut ascii = 0u64;
    let mut other = 0u64;
    for c in text.chars() {
        if c.is_ascii() {
            ascii += 1;
        } else {
            other += 1;
        }
    }
    ascii.div_ceil(4) + other
}

/// Runs one backend call and records it, unless an outer call on this thread is already being
/// measured (a backend that streams under the hood calls itself once more).
pub fn metered(
    model: &str,
    system: &str,
    input: &str,
    call: impl FnOnce() -> Result<String, String>,
) -> Result<String, String> {
    if METERING.with(|m| m.replace(true)) {
        return call();
    }
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            METERING.with(|m| m.set(false));
        }
    }
    let _reset = Reset;
    let started = Instant::now();
    let result = call();
    let (doc, kind) = TAG.with(|t| t.borrow().clone()).unwrap_or((None, "other"));
    record(Entry {
        at: SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0),
        doc,
        kind: kind.to_string(),
        model: model.to_string(),
        tokens_in: estimate_tokens(system) + estimate_tokens(input),
        tokens_out: result.as_ref().map(|r| estimate_tokens(r)).unwrap_or(0),
        ms: started.elapsed().as_millis() as u64,
        ok: result.is_ok(),
    });
    result
}

fn record(e: Entry) {
    let mut s = lock();
    s.session.add(&e);
    s.ledger.by_model.entry(e.model.clone()).or_default().add(&e);
    s.ledger.by_kind.entry(e.kind.clone()).or_default().add(&e);
    if let Some(doc) = &e.doc {
        s.ledger.by_doc.entry(doc.clone()).or_default().add(&e);
    }
    s.ledger.entries.push(e);
    let extra = s.ledger.entries.len().saturating_sub(KEEP_ENTRIES);
    if extra > 0 {
        s.ledger.entries.drain(..extra);
    }
    if let Some(path) = s.path.clone() {
        if let Ok(bytes) = serde_json::to_vec(&s.ledger) {
            let tmp = path.with_extension("json.tmp");
            if std::fs::write(&tmp, bytes).is_ok() {
                let _ = std::fs::rename(&tmp, &path);
            }
        }
    }
}

pub fn summary(doc: Option<&str>, limit: usize) -> Summary {
    let s = lock();
    let all_time = s.ledger.by_model.values().fold(Totals::default(), |mut acc, t| {
        acc.calls += t.calls;
        acc.tokens_in += t.tokens_in;
        acc.tokens_out += t.tokens_out;
        acc
    });
    let recent = s
        .ledger
        .entries
        .iter()
        .rev()
        .filter(|e| doc.is_none_or(|d| e.doc.as_deref() == Some(d)))
        .take(limit)
        .cloned()
        .collect();
    Summary {
        session: s.session.clone(),
        all_time,
        by_model: s.ledger.by_model.clone(),
        by_kind: s.ledger.by_kind.clone(),
        doc: doc.map(|d| s.ledger.by_doc.get(d).cloned().unwrap_or_default()),
        recent,
    }
}

/// Forgets every recorded call and total.
pub fn clear() {
    let mut s = lock();
    s.ledger = Ledger::default();
    s.session = Totals::default();
    if let Some(path) = s.path.clone() {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimates_latin_and_cjk_text() {
        assert_eq!(estimate_tokens(""), 0);
        assert_eq!(estimate_tokens("abcd"), 1);
        assert_eq!(estimate_tokens("abcde"), 2);
        assert_eq!(estimate_tokens("번역"), 2);
    }

    #[test]
    fn nested_calls_are_counted_once_and_tagged() {
        let _tag = scope(Some("doc-nested-test"), "ask");
        let out = metered("m", "sys", "in", || metered("m", "sys", "in", || Ok("reply".into())));
        assert_eq!(out.unwrap(), "reply");
        let s = lock();
        let mine: Vec<_> =
            s.ledger.entries.iter().filter(|e| e.doc.as_deref() == Some("doc-nested-test")).collect();
        assert_eq!(mine.len(), 1);
        assert_eq!(mine[0].kind, "ask");
    }
}
