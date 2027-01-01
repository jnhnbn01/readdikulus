//! Zotero Web API v3 client, hybrid local PDF storage reader, and bidirectional annotation sync.
//!
//! Settings live in `zotero.json` in the app data folder. The Zotero API key lives apart from it
//! in `zotero_key.json` (owner-only `0o600` on unix) and is never sent back to the webview.

use crate::annotations::{
    self, Annotation, SyncState, SyncSummary, ZoteroLink,
};
use crate::arxiv;
use crate::library::{Library, Meta};
use crate::link;
use crate::model;
use crate::pdf;
use crate::pdfmap;
use crate::zapi::{self, Api, BATCH, PushError, in_trash, push_error, version_of, zotero_error};
use md5::{Digest as _, Md5};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const ZOTERO_API_BASE: &str = "https://api.zotero.org";
pub const ZOTERO_KEY_PAGE: &str = "https://www.zotero.org/settings/keys/new";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    pub user_id: String,
    #[serde(default)]
    pub username: String,
    /// Optional path to the local Zotero data directory (e.g. `~/Zotero`). When set and
    /// `<local_dir>/storage/<attachmentKey>/*.pdf` exists, PDFs load locally with zero download.
    #[serde(default)]
    pub local_dir: String,
    #[serde(default = "default_true")]
    pub auto_sync: bool,
    /// Optional WebDAV server URL (e.g. `https://dav.example.com/dav` or `.../zotero`).
    #[serde(default)]
    pub webdav_url: String,
    /// Optional WebDAV username. Password is stored separately in `zotero_webdav_pass.json`.
    #[serde(default)]
    pub webdav_username: String,
}

fn default_true() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            user_id: String::new(),
            username: String::new(),
            local_dir: detect_local_dir().unwrap_or_default(),
            auto_sync: true,
            webdav_url: String::new(),
            webdav_username: String::new(),
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub settings: Settings,
    /// Last four characters of the saved Zotero API key, if one is saved.
    pub key_hint: Option<String>,
    pub local_storage_found: bool,
    pub default_local_dir: String,
    pub webdav_password_set: bool,
    pub webdav_configured: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KeyInfo {
    pub user_id: String,
    pub username: String,
    pub can_read: bool,
    pub can_write: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub key: String,
    pub name: String,
    pub parent_collection: Option<String>,
    pub num_items: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroItem {
    pub key: String,
    pub title: String,
    #[serde(default)]
    pub short_title: String,
    #[serde(default)]
    pub publication_title: String,
    pub authors: Vec<String>,
    pub year: String,
    pub item_type: String,
    pub doi: String,
    pub url: String,
    pub arxiv_id: Option<String>,
    pub tags: Vec<String>,
    pub collections: Vec<String>,
    pub attachment_key: Option<String>,
    pub attachment_filename: Option<String>,
    pub has_local_pdf: bool,
    pub has_cloud_pdf: bool,
    pub date_modified: String,
    #[serde(default)]
    pub version: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ItemsPage {
    pub items: Vec<ZoteroItem>,
    pub total: usize,
    pub start: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateItemInput {
    pub title: Option<String>,
    pub short_title: Option<String>,
    pub year: Option<String>,
    pub doi: Option<String>,
    pub url: Option<String>,
    pub tags: Option<Vec<String>>,
    pub collections: Option<Vec<String>>,
    #[serde(default)]
    pub expected_version: Option<u64>,
    #[serde(default)]
    pub force: bool,
    /// The same fields as they were before the edit. What is alike in both was not changed here.
    #[serde(default)]
    pub was: Option<Box<UpdateItemInput>>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct BatchModifyInput {
    pub item_keys: Vec<String>,
    pub add_collection: Option<String>,
    pub remove_collection: Option<String>,
    #[serde(default)]
    pub add_tags: Vec<String>,
    #[serde(default)]
    pub remove_tags: Vec<String>,
    pub rename_tag: Option<(String, String)>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub meta: Meta,
    pub link: ZoteroLink,
    pub annotations_pulled: usize,
    pub used_local_pdf: bool,
}

/// Default local Zotero data directory (`~/Zotero` on macOS).
pub fn default_local_dir() -> String {
    std::env::var_os("HOME")
        .map(|h| PathBuf::from(h).join("Zotero").display().to_string())
        .unwrap_or_default()
}

pub fn local_storage_exists(dir: &str) -> bool {
    let d = dir.trim();
    !d.is_empty() && Path::new(d).join("storage").is_dir()
}

pub fn detect_local_dir() -> Option<String> {
    let d = default_local_dir();
    local_storage_exists(&d).then_some(d)
}

static LOCAL_STORAGE_CACHE: OnceLock<Mutex<Option<(String, Instant, HashSet<String>)>>> =
    OnceLock::new();

fn invalidate_local_storage_cache() {
    if let Some(lock) = LOCAL_STORAGE_CACHE.get() {
        if let Ok(mut guard) = lock.lock() {
            *guard = None;
        }
    }
}

/// Copies a PDF directly into Zotero Desktop's local `storage/<attachment_key>/<filename>` folder
/// when a local Zotero directory is configured, so Zotero Desktop opens it immediately without
/// "File Not Found" errors.
fn write_local_zotero_storage(
    local_dir: &str,
    attachment_key: &str,
    filename: &str,
    pdf_bytes: &[u8],
) {
    if !local_storage_exists(local_dir) || !valid_zotero_key(attachment_key) {
        return;
    }
    let safe_name = filename
        .rsplit(['/', '\\'])
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("paper.pdf");
    let att_dir = Path::new(local_dir.trim())
        .join("storage")
        .join(attachment_key);
    if std::fs::create_dir_all(&att_dir).is_ok() {
        let dest = att_dir.join(safe_name);
        if write_private(&dest, pdf_bytes).is_ok() {
            invalidate_local_storage_cache();
        }
    }
}

fn upsert_disk_index(store: &Store, user_id: &str, item: &ZoteroItem) {
    let idx_path = store.index_path(user_id);
    if let Ok(bytes) = std::fs::read(&idx_path) {
        if let Ok(mut disk) = serde_json::from_slice::<DiskLibraryIndex>(&bytes) {
            if let Some(slot) = disk.items.iter_mut().find(|x| x.key == item.key) {
                *slot = item.clone();
            } else {
                disk.items.insert(0, item.clone());
            }
            if let Ok(out) = serde_json::to_vec(&disk) {
                let _ = write_private(&idx_path, &out);
            }
        }
    }
}

fn prune_disk_index(store: &Store, user_id: &str, remove_keys: &[String]) {
    if remove_keys.is_empty() {
        return;
    }
    let rm: HashSet<String> = remove_keys.iter().map(|k| k.to_ascii_uppercase()).collect();
    let idx_path = store.index_path(user_id);
    if let Ok(bytes) = std::fs::read(&idx_path) {
        if let Ok(mut disk) = serde_json::from_slice::<DiskLibraryIndex>(&bytes) {
            let before = disk.items.len();
            disk.items
                .retain(|x| !rm.contains(&x.key.to_ascii_uppercase()));
            if disk.items.len() != before {
                if let Ok(out) = serde_json::to_vec(&disk) {
                    let _ = write_private(&idx_path, &out);
                }
            }
        }
    }
}

/// Cached set of attachment keys currently present under `<local_dir>/storage/` (30s TTL) so
/// listing 40–100 Zotero items does O(1) lookups instead of dozens of `read_dir` syscalls.
fn local_storage_key_set(local_dir: &str) -> HashSet<String> {
    let dir_str = local_dir.trim();
    if dir_str.is_empty() {
        return HashSet::new();
    }
    let lock = LOCAL_STORAGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock() {
        if let Some((ref cached_dir, at, ref set)) = *guard {
            if cached_dir == dir_str && at.elapsed() < Duration::from_secs(30) {
                return set.clone();
            }
        }
    }
    let storage = Path::new(dir_str).join("storage");
    let mut set = HashSet::new();
    if let Ok(entries) = std::fs::read_dir(&storage) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(key) = name.to_str() else { continue };
            if valid_zotero_key(key) && entry.file_type().is_ok_and(|t| t.is_dir()) {
                set.insert(key.to_string());
            }
        }
    }
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((dir_str.to_string(), Instant::now(), set.clone()));
    }
    set
}

#[derive(Default)]
struct ZoteroApiCache {
    collections: HashMap<String, (u64, Vec<Collection>)>,
    items: HashMap<(String, Option<String>, Option<String>, usize, usize), (u64, ItemsPage)>,
    all_items: HashMap<String, DiskLibraryIndex>,
}

fn api_cache() -> &'static Mutex<ZoteroApiCache> {
    static CACHE: OnceLock<Mutex<ZoteroApiCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(ZoteroApiCache::default()))
}

fn invalidate_api_cache() {
    if let Ok(mut c) = api_cache().lock() {
        c.collections.clear();
        c.items.clear();
        c.all_items.clear();
    }
}

/// Clears all in-memory Zotero API and local storage index caches.
pub fn clear_caches() {
    invalidate_api_cache();
    if let Some(lock) = LOCAL_STORAGE_CACHE.get() {
        if let Ok(mut g) = lock.lock() {
            *g = None;
        }
    }
}

/// Finds the best PDF file inside `<local_dir>/storage/<attachment_key>/`, ignoring hidden dotfiles.
pub fn find_local_pdf(local_dir: &str, attachment_key: &str) -> Option<PathBuf> {
    if local_dir.trim().is_empty() || !valid_zotero_key(attachment_key) {
        return None;
    }
    let dir = Path::new(local_dir.trim())
        .join("storage")
        .join(attachment_key);
    let entries = std::fs::read_dir(dir).ok()?;
    let mut pdfs: Vec<(u64, PathBuf)> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or_default();
            !name.starts_with('.')
                && p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
        })
        .map(|p| {
            let sz = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            (sz, p)
        })
        .collect();
    // Prefer the largest non-empty PDF file in the folder.
    pdfs.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    pdfs.into_iter().next().map(|(_, p)| p)
}

pub fn valid_zotero_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 32
        && key.chars().all(|c| c.is_ascii_alphanumeric())
}

fn valid_user_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 20 && id.chars().all(|c| c.is_ascii_digit())
}

/// Persistent settings and API key store in the app data directory.
pub struct Store {
    settings_path: PathBuf,
    key_path: PathBuf,
    webdav_pass_path: PathBuf,
}

impl Store {
    pub fn new(app_data: &Path) -> Self {
        Self {
            settings_path: app_data.join("zotero.json"),
            key_path: app_data.join("zotero_key.json"),
            webdav_pass_path: app_data.join("zotero_webdav_pass.json"),
        }
    }

    pub fn index_path(&self, user_id: &str) -> PathBuf {
        self.settings_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(format!("zotero_index_{user_id}.json"))
    }

    pub fn is_configured(&self) -> bool {
        let s = self.settings();
        self.key().is_some() && valid_user_id(s.user_id.trim())
    }

    pub fn settings(&self) -> Settings {
        std::fs::read(&self.settings_path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save_settings(&self, s: &Settings) -> Result<(), String> {
        write_private(&self.settings_path, &serde_json::to_vec_pretty(s).unwrap())
            .map_err(|_| "Couldn't save the Zotero settings".to_string())
    }

    pub fn key(&self) -> Option<String> {
        if crate::keychain::is_active() {
            if let Some(k) = crate::keychain::get_secret(crate::keychain::ACCOUNT_ZOTERO_KEY) {
                let t = k.trim().to_string();
                if !t.is_empty() {
                    return Some(t);
                }
            }
        }
        std::fs::read(&self.key_path)
            .ok()
            .and_then(|b| serde_json::from_slice::<String>(&b).ok())
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty())
    }

    pub fn set_key(&self, key: Option<&str>) -> Result<(), String> {
        let key = key.map(str::trim).filter(|k| !k.is_empty());
        if key.is_some_and(|k| !k.chars().all(|c| c.is_ascii_graphic())) {
            return Err(
                "That doesn't look like a Zotero API key. Paste it without spaces or line breaks"
                    .into(),
            );
        }
        if crate::keychain::is_active() {
            let res = match key {
                Some(k) => crate::keychain::set_secret(crate::keychain::ACCOUNT_ZOTERO_KEY, k),
                None => crate::keychain::delete_secret(crate::keychain::ACCOUNT_ZOTERO_KEY),
            };
            if res.is_ok() {
                let _ = std::fs::remove_file(&self.key_path);
                return Ok(());
            }
        }
        match key {
            Some(k) => write_private(&self.key_path, &serde_json::to_vec(k).unwrap())
                .map_err(|_| "Couldn't save the Zotero API key".to_string()),
            None => {
                let _ = std::fs::remove_file(&self.key_path);
                Ok(())
            }
        }
    }

    pub fn webdav_password(&self) -> Option<String> {
        if crate::keychain::is_active() {
            if let Some(p) = crate::keychain::get_secret(crate::keychain::ACCOUNT_WEBDAV_PASS) {
                if !p.is_empty() {
                    return Some(p);
                }
            }
        }
        std::fs::read(&self.webdav_pass_path)
            .ok()
            .and_then(|b| serde_json::from_slice::<String>(&b).ok())
            .filter(|p| !p.is_empty())
    }

    pub fn set_webdav_password(&self, pass: Option<&str>) -> Result<(), String> {
        let pass = pass.filter(|p| !p.is_empty());
        if crate::keychain::is_active() {
            let res = match pass {
                Some(p) => crate::keychain::set_secret(crate::keychain::ACCOUNT_WEBDAV_PASS, p),
                None => crate::keychain::delete_secret(crate::keychain::ACCOUNT_WEBDAV_PASS),
            };
            if res.is_ok() {
                let _ = std::fs::remove_file(&self.webdav_pass_path);
                return Ok(());
            }
        }
        match pass {
            Some(p) => write_private(&self.webdav_pass_path, &serde_json::to_vec(p).unwrap())
                .map_err(|_| "Couldn't save the WebDAV password".to_string()),
            None => {
                let _ = std::fs::remove_file(&self.webdav_pass_path);
                Ok(())
            }
        }
    }

    pub fn key_hint(&self) -> Option<String> {
        let k = self.key()?;
        let chars: Vec<char> = k.chars().collect();
        if chars.len() >= 8 {
            Some(chars[chars.len() - 4..].iter().collect())
        } else {
            Some(String::new())
        }
    }

    pub fn config(&self) -> Config {
        let settings = self.settings();
        let local_storage_found = local_storage_exists(&settings.local_dir);
        let webdav_password_set = self.webdav_password().is_some();
        let webdav_configured = !settings.webdav_url.trim().is_empty();
        Config {
            settings,
            key_hint: self.key_hint(),
            local_storage_found,
            default_local_dir: default_local_dir(),
            webdav_password_set,
            webdav_configured,
        }
    }
}

fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // A name of its own, so that two at once don't write into the same one.
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let tmp = path.with_extension(format!("{}.tmp", N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(&tmp)?;
    let done = f.write_all(bytes).and_then(|()| f.sync_all()).and_then(|()| std::fs::rename(&tmp, path));
    if done.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    done
}

// ---- HTTP client ----------------------------------------------------------------------------

fn authed_http() -> Result<reqwest::blocking::Client, String> {
    static CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    if let Some(c) = CLIENT.get() {
        return Ok(c.clone());
    }
    let c = reqwest::blocking::Client::builder()
        .user_agent(concat!("openpaper/", env!("CARGO_PKG_VERSION")))
        // Never forward the Zotero API key across redirects to third-party storage hosts (S3).
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(45))
        // A connection from before the Mac slept or changed its network is dead, but doesn't say so.
        .pool_idle_timeout(Duration::from_secs(20))
        .tcp_keepalive(Duration::from_secs(20))
        .build()
        .map_err(|_| "Couldn't start a network connection".to_string())?;
    Ok(CLIENT.get_or_init(|| c).clone())
}

/// The connected library: requests to it, whose it is, and the settings.
fn connect(store: &Store) -> Result<(Api, String, Settings), String> {
    let (user_id, key, settings) = require_auth(store)?;
    Ok((Api::new(authed_http()?, &api_base(), &user_id, &key), user_id, settings))
}

fn download_http() -> Result<reqwest::blocking::Client, String> {
    static CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    if let Some(c) = CLIENT.get() {
        return Ok(c.clone());
    }
    let c = reqwest::blocking::Client::builder()
        .user_agent(concat!("openpaper/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|_| "Couldn't start a network connection".to_string())?;
    Ok(CLIENT.get_or_init(|| c).clone())
}

fn require_auth(store: &Store) -> Result<(String, String, Settings), String> {
    let settings = store.settings();
    let key = store
        .key()
        .ok_or_else(|| "Add a Zotero API key in Zotero settings".to_string())?;
    let user_id = settings.user_id.trim().to_string();
    if !valid_user_id(&user_id) {
        return Err("Add your numeric Zotero User ID in Zotero settings".into());
    }
    Ok((user_id, key, settings))
}

/// Said of a paper that is in the library of another account than the one connected now.
pub const OTHER_ACCOUNT: &str = "This paper is in the library of another Zotero account. Changes wait until that account is connected again";

/// Said of a paper whose item was deleted in Zotero.
const PAPER_GONE: &str = "This paper is no longer in Zotero";

/// Whether the paper is in another account's library. Its items are unknown to this one, which would look as if they
/// had been deleted: changes to them would be dropped, or sent as new ones.
fn of_other_account(link: &ZoteroLink, user_id: &str) -> bool {
    !link.user_id.is_empty() && link.user_id != user_id.trim()
}

/// Checks a Zotero API key via `GET /keys/{key}` and returns its user ID, username, and permissions.
pub fn verify_key(key: &str) -> Result<KeyInfo, String> {
    let v = Api::key_info(authed_http()?, &api_base(), key)?;
    let user_id = v["userID"]
        .as_u64()
        .map(|n| n.to_string())
        .or_else(|| v["userID"].as_str().map(String::from))
        .ok_or_else(|| "Zotero did not return a user ID for this key".to_string())?;
    let username = v["username"].as_str().unwrap_or_default().to_string();
    let user_access = &v["access"]["user"];
    let can_read = user_access["library"].as_bool().unwrap_or(false);
    let can_write = user_access["write"].as_bool().unwrap_or(false);
    Ok(KeyInfo {
        user_id,
        username,
        can_read,
        can_write,
    })
}

/// Lists all Zotero collections for the connected user. Nothing is sent again when nothing in the library changed.
pub fn list_collections(store: &Store) -> Result<Vec<Collection>, String> {
    let (api, user_id, _) = connect(store)?;
    let cached = api_cache().lock().ok().and_then(|c| c.collections.get(&user_id).cloned());
    if let Some((version, all)) = cached {
        let r = api.send(api.get("collections?limit=1").header("If-Modified-Since-Version", version.to_string()))?;
        if r.code == 304 {
            return Ok(all);
        }
    }
    let listed = api.list("collections")?;
    let mut out: Vec<Collection> = listed
        .items
        .iter()
        .filter_map(|item| {
            let data = &item["data"];
            Some(Collection {
                key: data["key"].as_str()?.to_string(),
                name: data["name"].as_str().unwrap_or("Untitled").to_string(),
                parent_collection: data["parentCollection"].as_str().filter(|s| !s.is_empty()).map(String::from),
                num_items: item["meta"]["numItems"].as_u64().unwrap_or(0) as usize,
            })
        })
        .collect();
    out.sort_by_key(|a| a.name.to_lowercase());
    if let (Some(version), Ok(mut c)) = (listed.version, api_cache().lock()) {
        c.collections.insert(user_id, (version, out.clone()));
    }
    Ok(out)
}

/// Lists top-level bibliographic items in the library or inside one collection (gzip + 304 cache).
pub fn list_items(
    store: &Store,
    collection: Option<&str>,
    query: Option<&str>,
    start: usize,
    limit: usize,
) -> Result<ItemsPage, String> {
    let (api, user_id, settings) = connect(store)?;
    let limit = limit.clamp(1, 100);
    let col_norm = collection
        .map(str::trim)
        .filter(|c| !c.is_empty())
        .map(String::from);
    let q_norm = query
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(String::from);
    let base = match col_norm.as_deref() {
        Some("__trash__") => "items/trash".to_string(),
        Some(col) if !valid_zotero_key(col) => return Err("Invalid Zotero collection key".into()),
        Some(col) => format!("collections/{col}/items/top"),
        None => "items/top".to_string(),
    };
    let mut pairs = url::form_urlencoded::Serializer::new(String::new());
    pairs.append_pair("limit", &limit.to_string());
    pairs.append_pair("start", &start.to_string());
    pairs.append_pair("sort", "dateModified");
    pairs.append_pair("direction", "desc");
    // PDFs saved without a parent item are papers too; `parse_zotero_item_fast` drops the
    // other attachments.
    pairs.append_pair("itemType", "-note");
    if let Some(ref q) = q_norm {
        pairs.append_pair("q", q);
        // `everything` searches shortTitle, title, creators, year, tags, venue, abstract, and notes.
        pairs.append_pair("qmode", "everything");
    }
    let path = format!("{base}?{}", pairs.finish());
    let cache_key = (user_id.clone(), col_norm, q_norm, start, limit);
    let cached_ver = api_cache()
        .lock()
        .ok()
        .and_then(|c| c.items.get(&cache_key).map(|(v, _)| *v));

    let mut req = api.get(&path);
    if let Some(ver) = cached_ver {
        req = req.header("If-Modified-Since-Version", ver.to_string());
    }
    let r = api.send(req)?;
    if r.code == 304 {
        if let Some((_, page)) = api_cache().lock().ok().and_then(|c| c.items.get(&cache_key).cloned()) {
            return Ok(page);
        }
        return Err("Couldn't read Zotero items".into());
    }
    if !(200..300).contains(&r.code) {
        return Err(push_error(r.code, &r.body).message());
    }
    let (latest_ver, total) = (r.version, r.total.unwrap_or(0));
    let raw: Vec<serde_json::Value> = serde_json::from_str(&r.body).map_err(|_| "Couldn't read Zotero items".to_string())?;
    let local_keys = local_storage_key_set(&settings.local_dir);
    let items = raw
        .iter()
        .filter_map(|v| parse_zotero_item_fast(v, &local_keys))
        .collect();
    let page = ItemsPage {
        items,
        total,
        start,
    };
    if let Some(ver) = latest_ver {
        if let Ok(mut c) = api_cache().lock() {
            if c.items.len() > 64 {
                c.items.clear();
            }
            c.items.insert(cache_key, (ver, page.clone()));
        }
    }
    Ok(page)
}

fn extract_key_from_href(href: &str) -> Option<String> {
    let seg = href.trim_end_matches('/').rsplit('/').next()?;
    valid_zotero_key(seg).then(|| seg.to_string())
}

#[cfg(test)]
fn parse_zotero_item(v: &serde_json::Value, local_dir: &str) -> Option<ZoteroItem> {
    let keys = local_storage_key_set(local_dir);
    parse_zotero_item_fast(v, &keys)
}

/// The title of a PDF saved in Zotero without a parent item, `None` for any other attachment.
fn standalone_pdf(data: &serde_json::Value) -> Option<String> {
    let text = |k: &str| data[k].as_str().map(str::trim).unwrap_or_default();
    let stem = |s: &str| match s.char_indices().rev().nth(3) {
        Some((i, _)) if s[i..].eq_ignore_ascii_case(".pdf") => Some(s[..i].trim().to_string()),
        _ => None,
    };
    let file = [text("filename"), text("path").rsplit(['/', '\\', ':']).next().unwrap_or_default()]
        .into_iter()
        .find_map(stem);
    let pdf = text("contentType").eq_ignore_ascii_case("application/pdf") || text("contentType").is_empty() && file.is_some();
    if text("itemType") != "attachment" || !text("parentItem").is_empty() || !pdf || text("linkMode") == "linked_url" {
        return None;
    }
    // Zotero names most of them "PDF" or after the file.
    let title = text("title");
    let generic = ["", "pdf", "full text", "full text pdf", "submitted version", "accepted version"];
    let named = (!generic.contains(&title.to_lowercase().as_str())).then(|| stem(title).unwrap_or_else(|| title.to_string()));
    let title = named.or(file).unwrap_or_default().replace('_', " ");
    Some(if title.trim().is_empty() { "Untitled".into() } else { title.trim().to_string() })
}

fn parse_zotero_item_fast(v: &serde_json::Value, local_keys: &HashSet<String>) -> Option<ZoteroItem> {
    let data = &v["data"];
    let item_type = data["itemType"].as_str().unwrap_or_default().to_string();
    let own_pdf = standalone_pdf(data);
    if matches!(item_type.as_str(), "attachment" | "note" | "annotation") && own_pdf.is_none() {
        return None;
    }
    let key = data["key"].as_str()?.to_string();
    let title = own_pdf.clone().unwrap_or_else(|| {
        data["title"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Untitled")
            .to_string()
    });
    let short_title = data["shortTitle"]
        .as_str()
        .map(str::trim)
        .unwrap_or_default()
        .to_string();
    let publication_title = data["publicationTitle"]
        .as_str()
        .or_else(|| data["proceedingsTitle"].as_str())
        .or_else(|| data["conferenceName"].as_str())
        .or_else(|| data["bookTitle"].as_str())
        .map(str::trim)
        .unwrap_or_default()
        .to_string();
    let authors = data["creators"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|c| {
                    if let Some(name) = c["name"].as_str().filter(|s| !s.trim().is_empty()) {
                        return Some(name.trim().to_string());
                    }
                    let first = c["firstName"].as_str().unwrap_or_default().trim();
                    let last = c["lastName"].as_str().unwrap_or_default().trim();
                    match (first.is_empty(), last.is_empty()) {
                        (false, false) => Some(format!("{first} {last}")),
                        (true, false) => Some(last.to_string()),
                        (false, true) => Some(first.to_string()),
                        (true, true) => None,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let year = v["meta"]["parsedDate"]
        .as_str()
        .or_else(|| data["date"].as_str())
        .and_then(|d| {
            d.split(|c: char| !c.is_ascii_digit())
                .find(|seg| seg.len() == 4)
        })
        .unwrap_or_default()
        .to_string();
    let doi = data["DOI"].as_str().unwrap_or_default().trim().to_string();
    let url = data["url"].as_str().unwrap_or_default().trim().to_string();
    let extra = data["extra"].as_str().unwrap_or_default();
    let arxiv_id = arxiv::parse_id(&url)
        .or_else(|| {
            extra.lines().find_map(|line| {
                let l = line.trim();
                l.strip_prefix("arXiv:")
                    .or_else(|| l.strip_prefix("arxiv:"))
                    .and_then(|rest| arxiv::parse_id(rest.split_whitespace().next().unwrap_or("")))
            })
        });
    let tags = data["tags"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|t| t["tag"].as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    let collections = data["collections"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|c| c.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();

    let att = &v["links"]["attachment"];
    let att_is_pdf = att["attachmentType"]
        .as_str()
        .is_some_and(|t| t.eq_ignore_ascii_case("application/pdf"));
    let attachment_key = if own_pdf.is_some() {
        Some(key.clone())
    } else if att_is_pdf {
        att["href"].as_str().and_then(extract_key_from_href)
    } else {
        None
    };
    let attachment_filename = if own_pdf.is_some() {
        data["filename"].as_str().filter(|s| !s.is_empty()).map(String::from)
    } else if att_is_pdf {
        att["title"].as_str().map(String::from)
    } else {
        None
    };
    let has_local_pdf = attachment_key
        .as_deref()
        .is_some_and(|k| local_keys.contains(k));
    let has_cloud_pdf = att_is_pdf && att["attachmentSize"].as_u64().unwrap_or(0) > 0
        || own_pdf.is_some() && (data["md5"].is_string() || v["links"]["enclosure"].is_object());
    let date_modified = data["dateModified"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let version = v["version"]
        .as_u64()
        .or_else(|| data["version"].as_u64())
        .unwrap_or(0);

    Some(ZoteroItem {
        key,
        title,
        short_title,
        publication_title,
        authors,
        year,
        item_type,
        doi,
        url,
        arxiv_id,
        tags,
        collections,
        attachment_key,
        attachment_filename,
        has_local_pdf,
        has_cloud_pdf,
        date_modified,
        version,
    })
}

#[derive(Clone, Debug)]
struct PdfAttachmentCandidate {
    key: String,
    name: String,
    link_mode: String,
    local_path: Option<String>,
    url: Option<String>,
}

/// Resolves a Zotero `linked_file` attachment path (absolute, `~/...`, or `attachments:...`) if it
/// exists on disk.
fn resolve_linked_pdf_path(raw: &str, local_dir: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let expanded = if let Some(rest) = trimmed.strip_prefix("~/") {
        let home = std::env::var_os("HOME")?;
        PathBuf::from(home).join(rest)
    } else if let Some(rest) = trimmed.strip_prefix("attachments:") {
        if local_dir.trim().is_empty() {
            return None;
        }
        Path::new(local_dir.trim()).join(rest.trim_start_matches(['/', '\\']))
    } else {
        PathBuf::from(trimmed)
    };
    expanded.is_file().then_some(expanded)
}

/// Finds all PDF attachments of a Zotero item (or the item itself, when it is a PDF without a
/// parent), ordered from most-reliable (stored locally or
/// imported file/url) to least-reliable (`linked_file`, `linked_url`), and the version of the library they were read at.
/// `None` when nothing in it changed since `known`.
fn find_pdf_attachments(api: &Api, item_key: &str, local_dir: &str, known: Option<u64>) -> Result<Option<(Vec<PdfAttachmentCandidate>, Option<u64>)>, PushError> {
    let (mut arr, version) = match api.list_since(&format!("items/{item_key}/children?itemType=attachment"), known) {
        Ok(None) => return Ok(None),
        Ok(Some(listed)) => (listed.items, listed.version),
        Err(e) => return Err(e),
    };
    if arr.is_empty() {
        arr.extend(api.object(&format!("items/{item_key}"))?.filter(|item| item["data"]["itemType"] == "attachment"));
    }
    let mut out: Vec<PdfAttachmentCandidate> = Vec::new();
    for child in arr {
        let data = &child["data"];
        if in_trash(&child) {
            continue;
        }
        let ct = data["contentType"].as_str().unwrap_or_default();
        let filename = data["filename"].as_str().unwrap_or_default();
        let title = data["title"].as_str().unwrap_or_default();
        let link_mode = data["linkMode"].as_str().unwrap_or_default().to_string();
        let path_str = data["path"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        let url_str = data["url"]
            .as_str()
            .map(str::trim)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
            .map(String::from);
        let looks_pdf = ct.eq_ignore_ascii_case("application/pdf")
            || filename.to_ascii_lowercase().ends_with(".pdf")
            || title.to_ascii_lowercase().ends_with(".pdf")
            || path_str
                .as_deref()
                .is_some_and(|p| p.to_ascii_lowercase().ends_with(".pdf"))
            || (ct.is_empty()
                && url_str
                    .as_deref()
                    .is_some_and(|u| u.to_ascii_lowercase().contains(".pdf")));
        if !looks_pdf {
            continue;
        }
        if let Some(k) = data["key"].as_str().filter(|k| valid_zotero_key(k)) {
            let name = if !filename.is_empty() {
                filename.to_string()
            } else if !title.is_empty() {
                title.to_string()
            } else {
                format!("{k}.pdf")
            };
            out.push(PdfAttachmentCandidate {
                key: k.to_string(),
                name,
                link_mode,
                local_path: path_str,
                url: url_str,
            });
        }
    }
    let priority = |c: &PdfAttachmentCandidate| -> u8 {
        if find_local_pdf(local_dir, &c.key).is_some() {
            return 0;
        }
        match c.link_mode.as_str() {
            "imported_file" | "imported_url" => 1,
            "linked_file" => {
                if c.local_path
                    .as_deref()
                    .and_then(|p| resolve_linked_pdf_path(p, local_dir))
                    .is_some()
                {
                    0
                } else {
                    2
                }
            }
            "linked_url" => 3,
            _ => 1,
        }
    };
    out.sort_by_key(priority);
    Ok(Some((out, version)))
}

fn looks_like_pdf_bytes(bytes: &[u8]) -> bool {
    let start = bytes
        .iter()
        .take(1024)
        .position(|b| !b.is_ascii_whitespace())
        .unwrap_or(0);
    bytes.get(start..).is_some_and(|s| s.starts_with(b"%PDF"))
}

/// Loads PDF bytes for a Zotero attachment:
/// 1. Local `~/Zotero/storage/<key>/*.pdf`
/// 2. WebDAV `{webdav_url}/zotero/<key>.zip` (when WebDAV is configured)
/// 3. Zotero Cloud Web API `/file`
///
/// Returns `(bytes, used_local_pdf)`.
fn load_attachment_pdf(
    user_id: &str,
    key: &str,
    settings: &Settings,
    webdav_pass: Option<&str>,
    attachment_key: &str,
) -> Result<(Vec<u8>, bool), String> {
    if let Some(path) = find_local_pdf(&settings.local_dir, attachment_key) {
        if let Ok(bytes) = std::fs::read(&path) {
            if !bytes.is_empty() {
                return Ok((bytes, true));
            }
        }
    }
    let mut webdav_err: Option<String> = None;
    if !settings.webdav_url.trim().is_empty() {
        match webdav_download_pdf(
            &settings.webdav_url,
            &settings.webdav_username,
            webdav_pass.unwrap_or_default(),
            attachment_key,
        ) {
            Ok(bytes) => return Ok((bytes, false)),
            Err(WebDavDownloadErr::NotFound(e)) => webdav_err = Some(e),
            Err(WebDavDownloadErr::Auth(e)) => return Err(e),
            Err(WebDavDownloadErr::Other(e)) => webdav_err = Some(e),
        }
    }
    let http = authed_http()?;
    let url = format!("{}/users/{user_id}/items/{attachment_key}/file", api_base());
    let ask = || http.get(&url).header("Zotero-API-Version", "3").header("Zotero-API-Key", key).send();
    // Once more when it stumbles.
    let r = ask()
        .ok()
        .filter(|r| !r.status().is_server_error())
        .map_or_else(ask, Ok)
        .map_err(|_| {
            webdav_err
                .clone()
                .unwrap_or_else(|| "Couldn't download the PDF from Zotero".to_string())
        })?;
    let code = r.status().as_u16();
    if matches!(code, 301 | 302 | 303 | 307 | 308) {
        let loc = r
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|h| h.to_str().ok())
            .ok_or_else(|| "Zotero returned an empty file redirect".to_string())?;
        if !loc.starts_with("https://") {
            return Err("Zotero file redirect was not HTTPS".into());
        }
        // Fetch the presigned storage URL without the Zotero API key header.
        let http = download_http()?;
        let fetch = || -> Result<Vec<u8>, String> {
            let dl = http.get(loc).send().map_err(|_| "Couldn't download the PDF from Zotero storage".to_string())?;
            if !dl.status().is_success() {
                return Err(format!("Couldn't download the PDF from Zotero storage (HTTP {})", dl.status().as_u16()));
            }
            dl.bytes().map(|b| b.to_vec()).map_err(|_| "Couldn't read the downloaded PDF".to_string())
        };
        return fetch().or_else(|_| fetch()).map(|bytes| (bytes, false));
    }
    if !(200..300).contains(&code) {
        if let Some(we) = webdav_err {
            return Err(we);
        }
        let body = r.text().unwrap_or_default();
        return Err(zotero_error(code, &body));
    }
    let bytes = r
        .bytes()
        .map_err(|_| "Couldn't read the PDF from Zotero".to_string())?;
    Ok((bytes.to_vec(), false))
}

// ---- WebDAV (Zotero .zip + .prop format) & Zotero Cloud upload ------------------------------

pub fn webdav_zotero_dir(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let url = reqwest::Url::parse(trimmed)
        .map_err(|_| "Enter a valid WebDAV URL starting with https:// or http://".to_string())?;
    if !matches!(url.scheme(), "https" | "http") || url.host_str().is_none() {
        return Err("Enter a valid WebDAV URL starting with https:// or http://".into());
    }
    if trimmed.to_ascii_lowercase().ends_with("/zotero") {
        Ok(trimmed.to_string())
    } else {
        Ok(format!("{trimmed}/zotero"))
    }
}

fn md5_hex(bytes: &[u8]) -> String {
    let digest = Md5::digest(bytes);
    let mut out = String::with_capacity(32);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

fn read_u16_le(b: &[u8], off: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(off..off + 2)?.try_into().ok()?))
}

fn read_u32_le(b: &[u8], off: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(off..off + 4)?.try_into().ok()?))
}

fn read_u64_le(b: &[u8], off: usize) -> Option<u64> {
    Some(u64::from_le_bytes(b.get(off..off + 8)?.try_into().ok()?))
}

fn zip_entry_is_junk(name: &str) -> bool {
    if name.ends_with('/') || name.starts_with("__MACOSX/") || name.contains("/__MACOSX/") {
        return true;
    }
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    base.starts_with("._")
        || base.eq_ignore_ascii_case(".DS_Store")
        || base.starts_with(".zotero-")
}

/// Extracts the best `.pdf` file from a Zotero WebDAV `.zip` archive (supports Store, Deflate,
/// non-UTF-8 filenames, ZIP64 fields, streaming archives, and raw uncompressed PDFs).
pub fn extract_pdf_from_zip(zip: &[u8]) -> Result<Vec<u8>, String> {
    if looks_like_pdf_bytes(zip) {
        return Ok(zip.to_vec());
    }
    if zip.len() < 22 {
        return Err("The WebDAV ZIP archive is incomplete".into());
    }
    // Locate End of Central Directory (PK\x05\x06) scanning backwards up to 64 KiB + 22 bytes,
    // verifying the comment length matches the exact end of the buffer so embedded bytes in a PDF
    // can't masquerade as EOCD.
    let search_start = zip.len().saturating_sub(65_557);
    let mut eocd = None;
    for i in (search_start..=zip.len() - 22).rev() {
        if &zip[i..i + 4] == b"PK\x05\x06" {
            let comment_len = read_u16_le(zip, i + 20).unwrap_or(0) as usize;
            if i + 22 + comment_len == zip.len() {
                eocd = Some(i);
                break;
            }
        }
    }
    if eocd.is_none() {
        for i in (search_start..=zip.len() - 22).rev() {
            if &zip[i..i + 4] == b"PK\x05\x06" {
                eocd = Some(i);
                break;
            }
        }
    }
    let eocd = eocd.ok_or_else(|| "Couldn't read the WebDAV ZIP archive".to_string())?;
    let total_entries = read_u16_le(zip, eocd + 10).unwrap_or(0) as usize;
    let cd_offset = read_u32_le(zip, eocd + 16).unwrap_or(0) as usize;

    struct ZipEntry {
        is_pdf_name: bool,
        method: u16,
        lfh_offset: usize,
        comp_size: usize,
        uncomp_size: usize,
        crc: u32,
    }

    let mut pos = cd_offset;
    let mut entries: Vec<ZipEntry> = Vec::new();
    let max_entries = if total_entries == 0 || total_entries == 0xFFFF {
        2048
    } else {
        total_entries
    };

    for _ in 0..max_entries {
        if pos + 46 > zip.len() || &zip[pos..pos + 4] != b"PK\x01\x02" {
            break;
        }
        let method = read_u16_le(zip, pos + 10).unwrap_or(0);
        let crc = read_u32_le(zip, pos + 16).unwrap_or(0);
        let mut comp_size = read_u32_le(zip, pos + 20).unwrap_or(0) as usize;
        let mut uncomp_size = read_u32_le(zip, pos + 24).unwrap_or(0) as usize;
        let name_len = read_u16_le(zip, pos + 28).unwrap_or(0) as usize;
        let extra_len = read_u16_le(zip, pos + 30).unwrap_or(0) as usize;
        let comment_len = read_u16_le(zip, pos + 32).unwrap_or(0) as usize;
        let mut lfh_offset = read_u32_le(zip, pos + 42).unwrap_or(0) as usize;
        let name_bytes = zip.get(pos + 46..pos + 46 + name_len).unwrap_or(&[]);
        // Lossy UTF-8 decoding keeps ASCII `.pdf` suffixes intact even for CP949/Latin-1 names.
        let name = String::from_utf8_lossy(name_bytes);
        let extra = zip
            .get(pos + 46 + name_len..pos + 46 + name_len + extra_len)
            .unwrap_or(&[]);
        // Parse ZIP64 extra field (header ID 0x0001) when standard 32-bit fields overflow.
        if comp_size == 0xFFFF_FFFF || uncomp_size == 0xFFFF_FFFF || lfh_offset == 0xFFFF_FFFF {
            let mut ep = 0usize;
            while ep + 4 <= extra.len() {
                let tag = read_u16_le(extra, ep).unwrap_or(0);
                let sz = read_u16_le(extra, ep + 2).unwrap_or(0) as usize;
                let data_end = (ep + 4 + sz).min(extra.len());
                if tag == 0x0001 {
                    let mut p = ep + 4;
                    if uncomp_size == 0xFFFF_FFFF && p + 8 <= data_end {
                        uncomp_size = read_u64_le(extra, p).unwrap_or(0) as usize;
                        p += 8;
                    }
                    if comp_size == 0xFFFF_FFFF && p + 8 <= data_end {
                        comp_size = read_u64_le(extra, p).unwrap_or(0) as usize;
                        p += 8;
                    }
                    if lfh_offset == 0xFFFF_FFFF && p + 8 <= data_end {
                        lfh_offset = read_u64_le(extra, p).unwrap_or(0) as usize;
                    }
                    break;
                }
                ep = data_end;
            }
        }
        pos += 46 + name_len + extra_len + comment_len;

        if zip_entry_is_junk(&name) {
            continue;
        }
        entries.push(ZipEntry {
            is_pdf_name: name.to_ascii_lowercase().ends_with(".pdf"),
            method,
            lfh_offset,
            comp_size,
            uncomp_size,
            crc,
        });
    }

    if entries.is_empty() {
        return Err("No PDF file was found inside the WebDAV archive".to_string());
    }
    // Prefer `.pdf` files first, then larger entries first.
    entries.sort_by(|a, b| {
        b.is_pdf_name
            .cmp(&a.is_pdf_name)
            .then_with(|| b.uncomp_size.max(b.comp_size).cmp(&a.uncomp_size.max(a.comp_size)))
    });

    let decompress = |e: &ZipEntry| -> Result<Vec<u8>, String> {
        if e.lfh_offset + 30 > zip.len() || &zip[e.lfh_offset..e.lfh_offset + 4] != b"PK\x03\x04" {
            return Err("The WebDAV ZIP entry header is damaged".into());
        }
        let lfh_name_len = read_u16_le(zip, e.lfh_offset + 26).unwrap_or(0) as usize;
        let lfh_extra_len = read_u16_le(zip, e.lfh_offset + 28).unwrap_or(0) as usize;
        let data_start = e.lfh_offset + 30 + lfh_name_len + lfh_extra_len;
        let comp = zip
            .get(data_start..data_start.saturating_add(e.comp_size))
            .ok_or_else(|| "The WebDAV ZIP entry is truncated".to_string())?;

        let raw = match e.method {
            0 => comp.to_vec(),
            8 => {
                let mut dec = flate2::read::DeflateDecoder::new(comp);
                let mut out = Vec::new();
                dec.read_to_end(&mut out)
                    .map_err(|_| "Couldn't decompress the PDF from WebDAV".to_string())?;
                out
            }
            _ => return Err("Unsupported compression method in WebDAV ZIP".into()),
        };
        if e.crc != 0 && crc32fast::hash(&raw) != e.crc {
            return Err("The PDF downloaded from WebDAV failed integrity check".into());
        }
        Ok(raw)
    };

    let mut first_ok: Option<Vec<u8>> = None;
    let mut last_err: Option<String> = None;
    for entry in &entries {
        match decompress(entry) {
            Ok(raw) => {
                if looks_like_pdf_bytes(&raw) {
                    return Ok(raw);
                }
                if first_ok.is_none() {
                    first_ok = Some(raw);
                }
            }
            Err(e) => last_err = Some(e),
        }
    }
    first_ok.ok_or_else(|| {
        last_err.unwrap_or_else(|| "No PDF file was found inside the WebDAV archive".to_string())
    })
}

/// Packs one PDF file into a standard UTF-8 ZIP archive (Store method, matching Zotero WebDAV).
pub fn pack_pdf_to_zip(filename: &str, data: &[u8]) -> Vec<u8> {
    let safe_name = filename.rsplit(['/', '\\']).next().unwrap_or("paper.pdf");
    let name_bytes = safe_name.as_bytes();
    let crc = crc32fast::hash(data);
    let size = data.len() as u32;
    let name_len = name_bytes.len() as u16;
    let flags: u16 = 0x0800; // UTF-8 filename

    let mut out = Vec::with_capacity(data.len() + name_bytes.len() * 2 + 128);
    // Local file header
    out.extend_from_slice(b"PK\x03\x04");
    out.extend_from_slice(&20u16.to_le_bytes()); // version needed
    out.extend_from_slice(&flags.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // method: Store
    out.extend_from_slice(&0u16.to_le_bytes()); // mod time
    out.extend_from_slice(&0u16.to_le_bytes()); // mod date
    out.extend_from_slice(&crc.to_le_bytes());
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(&name_len.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // extra len
    out.extend_from_slice(name_bytes);
    out.extend_from_slice(data);

    let cd_offset = out.len() as u32;
    // Central directory header
    out.extend_from_slice(b"PK\x01\x02");
    out.extend_from_slice(&20u16.to_le_bytes()); // version made by
    out.extend_from_slice(&20u16.to_le_bytes()); // version needed
    out.extend_from_slice(&flags.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // method: Store
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&crc.to_le_bytes());
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(&name_len.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // extra len
    out.extend_from_slice(&0u16.to_le_bytes()); // comment len
    out.extend_from_slice(&0u16.to_le_bytes()); // disk number
    out.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
    out.extend_from_slice(&0u32.to_le_bytes()); // external attrs
    out.extend_from_slice(&0u32.to_le_bytes()); // local header offset
    out.extend_from_slice(name_bytes);

    let cd_size = (out.len() as u32) - cd_offset;
    // End of central directory
    out.extend_from_slice(b"PK\x05\x06");
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

enum WebDavDownloadErr {
    /// File not present on WebDAV (HTTP 404); caller may try Zotero Cloud fallback.
    NotFound(String),
    /// Invalid WebDAV credentials (HTTP 401); fail fast.
    Auth(String),
    /// Network, server, or archive error; caller may still try Zotero Cloud fallback.
    Other(String),
}

fn webdav_download_pdf(
    raw_url: &str,
    username: &str,
    password: &str,
    attachment_key: &str,
) -> Result<Vec<u8>, WebDavDownloadErr> {
    let dir = webdav_zotero_dir(raw_url).map_err(WebDavDownloadErr::Other)?;
    let url = format!("{dir}/{attachment_key}.zip");
    let http = download_http().map_err(WebDavDownloadErr::Other)?;
    let send = || {
        let mut req = http.get(&url);
        if !username.trim().is_empty() {
            req = req.basic_auth(username.trim(), Some(password));
        }
        req.send()
    };
    // Retry once on transient network drop or 5xx response.
    let r = match send() {
        Ok(resp) if resp.status().is_server_error() => send().unwrap_or(resp),
        Ok(resp) => resp,
        Err(_) => send().map_err(|_| {
            WebDavDownloadErr::Other(
                "Couldn't reach the WebDAV server. Check the URL in Zotero settings".to_string(),
            )
        })?,
    };
    let code = r.status().as_u16();
    if code == 401 {
        return Err(WebDavDownloadErr::Auth(
            "WebDAV rejected the username or password. Check Zotero settings".into(),
        ));
    }
    if code == 404 {
        return Err(WebDavDownloadErr::NotFound(
            "The PDF was not found on the WebDAV server yet".into(),
        ));
    }
    if !(200..300).contains(&code) {
        return Err(WebDavDownloadErr::Other(format!(
            "WebDAV download failed (HTTP {code})"
        )));
    }
    let bytes = r
        .bytes()
        .or_else(|_| send().and_then(|r| r.error_for_status()).and_then(|r| r.bytes()))
        .map_err(|_| WebDavDownloadErr::Other("Couldn't read the ZIP file from WebDAV".to_string()))?;
    extract_pdf_from_zip(&bytes).map_err(WebDavDownloadErr::Other)
}

fn webdav_upload_pdf(
    raw_url: &str,
    username: &str,
    password: &str,
    attachment_key: &str,
    filename: &str,
    pdf_bytes: &[u8],
    md5: &str,
    mtime_ms: u64,
) -> Result<(), String> {
    let dir = webdav_zotero_dir(raw_url)?;
    let http = download_http()?;
    let zip_bytes = pack_pdf_to_zip(filename, pdf_bytes);
    let zip_url = format!("{dir}/{attachment_key}.zip");
    let mut put_zip = http
        .put(&zip_url)
        .header(reqwest::header::CONTENT_TYPE, "application/zip")
        .body(zip_bytes);
    if !username.trim().is_empty() {
        put_zip = put_zip.basic_auth(username.trim(), Some(password));
    }
    let rz = put_zip
        .send()
        .map_err(|_| "Couldn't upload the PDF to WebDAV".to_string())?;
    let zcode = rz.status().as_u16();
    if zcode == 401 || zcode == 403 {
        return Err("WebDAV rejected the username or password during upload".into());
    }
    if !(200..300).contains(&zcode) {
        return Err(format!("WebDAV PDF upload failed (HTTP {zcode})"));
    }

    let prop = format!(
        "<properties version=\"1\"><mtime>{mtime_ms}</mtime><hash>{md5}</hash></properties>"
    );
    let prop_url = format!("{dir}/{attachment_key}.prop");
    let mut put_prop = http
        .put(&prop_url)
        .header(reqwest::header::CONTENT_TYPE, "text/xml")
        .body(prop);
    if !username.trim().is_empty() {
        put_prop = put_prop.basic_auth(username.trim(), Some(password));
    }
    let rp = put_prop
        .send()
        .map_err(|_| "Couldn't write the WebDAV metadata file".to_string())?;
    let pcode = rp.status().as_u16();
    if !(200..300).contains(&pcode) {
        return Err(format!("WebDAV metadata upload failed (HTTP {pcode})"));
    }
    Ok(())
}

/// Tests WebDAV credentials and reachability against `{webdav_url}/zotero/`.
pub fn test_webdav(store: &Store) -> Result<String, String> {
    let s = store.settings();
    if s.webdav_url.trim().is_empty() {
        return Err("Enter a WebDAV server URL first".into());
    }
    let dir = webdav_zotero_dir(&s.webdav_url)?;
    let pass = store.webdav_password().unwrap_or_default();
    let http = download_http()?;
    let method = reqwest::Method::from_bytes(b"PROPFIND").unwrap();
    let mut req = http.request(method, format!("{dir}/")).header("Depth", "0");
    if !s.webdav_username.trim().is_empty() {
        req = req.basic_auth(s.webdav_username.trim(), Some(&pass));
    }
    let r = req
        .send()
        .map_err(|_| "Couldn't reach the WebDAV server. Check the URL".to_string())?;
    let code = r.status().as_u16();
    if code == 401 || code == 403 {
        return Err("WebDAV rejected the username or password".into());
    }
    if code == 404 {
        return Err(format!("The /zotero folder was not found at {dir}"));
    }
    if code == 207 || (200..300).contains(&code) {
        return Ok(dir);
    }
    // Some WebDAV servers reject PROPFIND on root; retry with OPTIONS.
    let mut opt = http.request(reqwest::Method::OPTIONS, format!("{dir}/"));
    if !s.webdav_username.trim().is_empty() {
        opt = opt.basic_auth(s.webdav_username.trim(), Some(&pass));
    }
    let r2 = opt
        .send()
        .map_err(|_| "Couldn't reach the WebDAV server".to_string())?;
    if (200..300).contains(&r2.status().as_u16()) {
        Ok(dir)
    } else {
        Err(format!("WebDAV server returned HTTP {code}"))
    }
}

/// 3-step Zotero Cloud Web API v3 file upload (used when WebDAV is not configured).
fn cloud_upload_pdf(api: &Api, attachment_key: &str, filename: &str, pdf_bytes: &[u8], md5: &str, mtime_ms: u64) -> Result<(), PushError> {
    let path = format!("items/{attachment_key}/file");
    let form = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("md5", md5)
        .append_pair("filename", filename)
        .append_pair("filesize", &pdf_bytes.len().to_string())
        .append_pair("mtime", &mtime_ms.to_string())
        .finish();
    let r = match api.ask(api.post_form(&path, form).header("If-None-Match", "*")) {
        // It has a file already: this one, when an earlier answer got lost.
        Err(PushError::AlreadySent) => return Ok(()),
        r => r?,
    };
    let v = r.json()?;
    if v["exists"].as_u64() == Some(1) {
        return Ok(());
    }
    let text = |k: &str| v[k].as_str().unwrap_or_default();
    let (upload_url, upload_key) = (text("url"), text("uploadKey"));
    if upload_url.is_empty() || upload_key.is_empty() {
        return Err(PushError::Stop("Couldn't read Zotero's upload authorization".into()));
    }
    let (prefix, suffix) = (text("prefix"), text("suffix"));
    let mut payload = Vec::with_capacity(prefix.len() + pdf_bytes.len() + suffix.len());
    payload.extend_from_slice(prefix.as_bytes());
    payload.extend_from_slice(pdf_bytes);
    payload.extend_from_slice(suffix.as_bytes());
    let content_type = v["contentType"].as_str().unwrap_or("application/octet-stream");
    let http = download_http().map_err(PushError::Stop)?;
    let up = || http.post(upload_url).header(reqwest::header::CONTENT_TYPE, content_type).body(payload.clone()).send();
    let up = up().ok().filter(|r| !r.status().is_server_error()).map_or_else(up, Ok);
    let up = up.map_err(|_| PushError::Stop("Couldn't reach Zotero's storage. Check your connection".into()))?;
    if !up.status().is_success() {
        return Err(PushError::Stop(format!("Zotero storage upload failed (HTTP {})", up.status().as_u16())));
    }
    let form = url::form_urlencoded::Serializer::new(String::new()).append_pair("upload", upload_key).finish();
    match api.ask(api.post_form(&path, form).header("If-None-Match", "*")) {
        Ok(_) | Err(PushError::AlreadySent) => Ok(()),
        Err(e) => Err(e),
    }
}

/// Makes an item in Zotero and returns its key. The key is chosen here, so that asking twice makes it once.
fn create_zotero_item(api: &Api, mut item: serde_json::Value) -> Result<String, String> {
    let key = new_zotero_key();
    item["key"] = key.as_str().into();
    item["version"] = 0.into();
    match api.write(&[item])?.remove(0) {
        Ok(_) | Err(PushError::AlreadySent) => Ok(key),
        Err(PushError::Refused(m)) => Err(format!("Couldn't add the paper to Zotero: {m}")),
        Err(e) => Err(e.message()),
    }
}

/// Uploads a PDF into an existing Zotero attachment item (always caching locally in
/// `~/Zotero/storage/<key>/<filename>` when local Zotero storage exists, plus uploading to WebDAV
/// if configured or Zotero Cloud otherwise).
fn upload_attachment_file(
    api: &Api,
    settings: &Settings,
    webdav_pass: Option<&str>,
    attachment_key: &str,
    filename: &str,
    pdf_bytes: &[u8],
) -> Result<(), PushError> {
    // Always populate local Zotero storage first so Zotero Desktop on this Mac finds the PDF right away.
    write_local_zotero_storage(&settings.local_dir, attachment_key, filename, pdf_bytes);

    let md5 = md5_hex(pdf_bytes);
    let mtime_ms = now_millis();
    if !settings.webdav_url.trim().is_empty() {
        // Retry once on transient WebDAV network hiccups.
        let attempt = webdav_upload_pdf(
            &settings.webdav_url,
            &settings.webdav_username,
            webdav_pass.unwrap_or_default(),
            attachment_key,
            filename,
            pdf_bytes,
            &md5,
            mtime_ms,
        );
        if attempt.is_err() {
            std::thread::sleep(Duration::from_millis(450));
            webdav_upload_pdf(
                &settings.webdav_url,
                &settings.webdav_username,
                webdav_pass.unwrap_or_default(),
                attachment_key,
                filename,
                pdf_bytes,
                &md5,
                mtime_ms,
            )
            .map_err(PushError::Stop)?;
        }
        Ok(())
    } else {
        cloud_upload_pdf(api, attachment_key, filename, pdf_bytes, &md5, mtime_ms)
    }
}

#[derive(Default, Debug)]
struct LookedUpMeta {
    item_type: Option<String>,
    title: Option<String>,
    short_title: Option<String>,
    creators: Vec<serde_json::Value>,
    date: Option<String>,
    doi: Option<String>,
    url: Option<String>,
    publication_title: Option<String>,
    volume: Option<String>,
    issue: Option<String>,
    pages: Option<String>,
    publisher: Option<String>,
    abstract_note: Option<String>,
    repository: Option<String>,
    archive_id: Option<String>,
    library_catalog: Option<String>,
    extra: Option<String>,
    tags: Vec<String>,
}

fn auto_short_title(title: &str) -> Option<String> {
    let (head, _) = title.split_once(':')?;
    let trimmed = head.trim();
    if trimmed.len() >= 2 && trimmed.len() <= 48 && trimmed.split_whitespace().count() <= 5 {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// Maps common arXiv AI/CS/Stat category codes into Zotero's official arXiv translator tag labels.
fn arxiv_category_label(cat: &str) -> String {
    match cat {
        "cs.CV" => "Computer Science - Computer Vision and Pattern Recognition".into(),
        "cs.LG" => "Computer Science - Machine Learning".into(),
        "cs.CL" => "Computer Science - Computation and Language".into(),
        "cs.AI" => "Computer Science - Artificial Intelligence".into(),
        "cs.RO" => "Computer Science - Robotics".into(),
        "cs.GR" => "Computer Science - Graphics".into(),
        "cs.NE" => "Computer Science - Neural and Evolutionary Computing".into(),
        "cs.IR" => "Computer Science - Information Retrieval".into(),
        "cs.SD" => "Computer Science - Sound".into(),
        "cs.MM" => "Computer Science - Multimedia".into(),
        "cs.HC" => "Computer Science - Human-Computer Interaction".into(),
        "cs.DC" => "Computer Science - Distributed, Parallel, and Cluster Computing".into(),
        "cs.CR" => "Computer Science - Cryptography and Security".into(),
        "cs.SY" | "eess.SY" => "Electrical Engineering and Systems Science - Systems and Control".into(),
        "eess.IV" => "Electrical Engineering and Systems Science - Image and Video Processing".into(),
        "eess.AS" => "Electrical Engineering and Systems Science - Audio and Speech Processing".into(),
        "stat.ML" => "Statistics - Machine Learning".into(),
        "math.OC" => "Mathematics - Optimization and Control".into(),
        _ => cat.to_string(),
    }
}

fn lookup_crossref_by_doi(http: &reqwest::blocking::Client, doi: &str) -> Option<LookedUpMeta> {
    let mut u = reqwest::Url::parse("https://api.crossref.org/works/").ok()?;
    {
        let mut segs = u.path_segments_mut().ok()?;
        segs.pop_if_empty().push(doi);
    }
    let r = http.get(u).send().ok()?;
    if !r.status().is_success() {
        return None;
    }
    let body = r.text().unwrap_or_default();
    let v: serde_json::Value = serde_json::from_str(&body).ok()?;
    let meta = lookup_crossref_work(&v["message"]);
    meta.title.is_some().then_some(meta)
}

/// Fetches rich Zotero-parity metadata directly from arXiv's Atom API (+ Crossref when a published
/// DOI is present), populating creators, abstract, exact date, DOI, shortTitle, categories,
/// journalRef/comment, repository, archiveID, and libraryCatalog.
fn fetch_rich_arxiv_metadata(arxiv_id: &str) -> LookedUpMeta {
    let bare = arxiv_id.split('v').next().unwrap_or(arxiv_id).trim();
    let mut out = LookedUpMeta {
        item_type: Some("preprint".into()),
        url: Some(format!("https://arxiv.org/abs/{arxiv_id}")),
        doi: Some(format!("10.48550/arXiv.{bare}")),
        repository: Some("arXiv".into()),
        archive_id: Some(format!("arXiv:{arxiv_id}")),
        library_catalog: Some("arXiv.org".into()),
        extra: Some(format!("arXiv:{arxiv_id}")),
        ..Default::default()
    };
    let Ok(http) = reqwest::blocking::Client::builder()
        .user_agent("Readdikulus/0.8 (mailto:openpaper@sionic.ai)")
        .timeout(Duration::from_secs(8))
        .build()
    else {
        return out;
    };
    let api_url = format!("https://export.arxiv.org/api/query?id_list={arxiv_id}");
    let Ok(resp) = http.get(&api_url).send() else {
        return out;
    };
    if !resp.status().is_success() {
        return out;
    }
    let xml = resp.text().unwrap_or_default();
    let Ok(doc) = roxmltree::Document::parse(&xml) else {
        return out;
    };
    let Some(entry) = doc.descendants().find(|n| n.has_tag_name("entry")) else {
        return out;
    };
    let clean = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");

    if let Some(t) = entry
        .children()
        .find(|n| n.has_tag_name("title"))
        .and_then(|n| n.text())
    {
        let ct = clean(t);
        if !ct.is_empty() {
            out.short_title = auto_short_title(&ct);
            out.title = Some(ct);
        }
    }
    if let Some(s) = entry
        .children()
        .find(|n| n.has_tag_name("summary"))
        .and_then(|n| n.text())
    {
        let cs = clean(s);
        if !cs.is_empty() {
            out.abstract_note = Some(cs);
        }
    }
    if let Some(p) = entry
        .children()
        .find(|n| n.has_tag_name("published"))
        .and_then(|n| n.text())
    {
        if let Some(d) = p.split('T').next().map(str::trim).filter(|s| !s.is_empty()) {
            out.date = Some(d.to_string());
        }
    }
    let mut creators = Vec::new();
    for author in entry.children().filter(|n| n.has_tag_name("author")) {
        if let Some(name) = author
            .children()
            .find(|n| n.has_tag_name("name"))
            .and_then(|n| n.text())
        {
            if let Some(c) = creator_from_name(&clean(name)) {
                creators.push(c);
            }
        }
    }
    if !creators.is_empty() {
        out.creators = creators;
    }
    let mut primary_cat: Option<String> = None;
    let mut tags: Vec<String> = Vec::new();
    for child in entry.children() {
        let tag = child.tag_name().name();
        if tag == "primary_category" {
            if let Some(term) = child.attribute("term").map(str::trim).filter(|s| !s.is_empty()) {
                primary_cat = Some(term.to_string());
            }
        } else if tag == "category" {
            if let Some(term) = child.attribute("term").map(str::trim).filter(|s| !s.is_empty()) {
                let label = arxiv_category_label(term);
                if !tags.iter().any(|x| x.eq_ignore_ascii_case(&label)) {
                    tags.push(label);
                }
            }
        }
    }
    out.tags = tags;

    let comment = entry
        .children()
        .find(|n| n.tag_name().name() == "comment")
        .and_then(|n| n.text())
        .map(clean)
        .filter(|s| !s.is_empty());
    let journal_ref = entry
        .children()
        .find(|n| n.tag_name().name() == "journal_ref")
        .and_then(|n| n.text())
        .map(clean)
        .filter(|s| !s.is_empty());
    let published_doi = entry
        .children()
        .find(|n| n.tag_name().name() == "doi")
        .and_then(|n| n.text())
        .map(clean)
        .filter(|s| !s.is_empty());

    let mut extra_lines = Vec::new();
    match &primary_cat {
        Some(cat) => extra_lines.push(format!("arXiv:{arxiv_id} [{cat}]")),
        None => extra_lines.push(format!("arXiv:{arxiv_id}")),
    }
    if let Some(ref c) = comment {
        extra_lines.push(format!("Comment: {c}"));
    }
    if let Some(ref j) = journal_ref {
        extra_lines.push(format!("Journal-ref: {j}"));
    }
    out.extra = Some(extra_lines.join("\n"));

    // If the paper has a published DOI, enrich publication venue/pages/volume from Crossref.
    if let Some(ref pdoi) = published_doi {
        out.doi = Some(pdoi.clone());
        if let Some(cr) = lookup_crossref_by_doi(&http, pdoi) {
            if cr.publication_title.is_some() {
                out.publication_title = cr.publication_title;
            }
            if cr.volume.is_some() {
                out.volume = cr.volume;
            }
            if cr.issue.is_some() {
                out.issue = cr.issue;
            }
            if cr.pages.is_some() {
                out.pages = cr.pages;
            }
            if cr.publisher.is_some() {
                out.publisher = cr.publisher;
            }
            if cr.item_type.is_some() {
                out.item_type = cr.item_type;
            }
        }
    }
    out
}

fn apply_looked_up_meta(
    parent_obj: &mut serde_json::Map<String, serde_json::Value>,
    meta: LookedUpMeta,
    fallback_title: &str,
) {
    let item_type = meta
        .item_type
        .unwrap_or_else(|| "journalArticle".to_string());
    let title = meta
        .title
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| fallback_title.to_string());
    parent_obj.insert("itemType".into(), serde_json::json!(item_type));
    parent_obj.insert("title".into(), serde_json::json!(title));
    if let Some(st) = meta.short_title.or_else(|| auto_short_title(&title)) {
        parent_obj.insert("shortTitle".into(), serde_json::json!(st));
    }
    if !meta.creators.is_empty() {
        parent_obj.insert("creators".into(), serde_json::Value::Array(meta.creators));
    }
    if let Some(d) = meta.date {
        parent_obj.insert("date".into(), serde_json::json!(d));
    }
    if let Some(doi) = meta.doi {
        parent_obj.insert("DOI".into(), serde_json::json!(doi));
    }
    if let Some(u) = meta.url {
        parent_obj.insert("url".into(), serde_json::json!(u));
    }
    if let Some(abs) = meta.abstract_note {
        parent_obj.insert("abstractNote".into(), serde_json::json!(abs));
    }
    if let Some(ex) = meta.extra {
        parent_obj.insert("extra".into(), serde_json::json!(ex));
    }
    if let Some(cat) = meta.library_catalog {
        parent_obj.insert("libraryCatalog".into(), serde_json::json!(cat));
    }
    if item_type == "preprint" {
        if let Some(repo) = meta.repository {
            parent_obj.insert("repository".into(), serde_json::json!(repo));
        }
        if let Some(aid) = meta.archive_id {
            parent_obj.insert("archiveID".into(), serde_json::json!(aid));
        }
    } else if item_type == "conferencePaper" {
        if let Some(pt) = meta.publication_title {
            parent_obj.insert("proceedingsTitle".into(), serde_json::json!(pt));
        }
        if let Some(v) = meta.volume {
            parent_obj.insert("volume".into(), serde_json::json!(v));
        }
        if let Some(p) = meta.pages {
            parent_obj.insert("pages".into(), serde_json::json!(p));
        }
        if let Some(pub_) = meta.publisher {
            parent_obj.insert("publisher".into(), serde_json::json!(pub_));
        }
    } else {
        if let Some(pt) = meta.publication_title {
            parent_obj.insert("publicationTitle".into(), serde_json::json!(pt));
        }
        if let Some(v) = meta.volume {
            parent_obj.insert("volume".into(), serde_json::json!(v));
        }
        if let Some(i) = meta.issue {
            parent_obj.insert("issue".into(), serde_json::json!(i));
        }
        if let Some(p) = meta.pages {
            parent_obj.insert("pages".into(), serde_json::json!(p));
        }
    }
    if !meta.tags.is_empty() {
        let tag_objs: Vec<serde_json::Value> = meta
            .tags
            .into_iter()
            .map(|t| serde_json::json!({ "tag": t, "type": 1 }))
            .collect();
        parent_obj.insert("tags".into(), serde_json::Value::Array(tag_objs));
    }
}

fn find_doi_in_text(text: &str) -> Option<String> {
    let re = regex::Regex::new(r#"(?i)\b(10\.\d{4,9}/[^\s"'<>\]\)]+)"#).ok()?;
    let m = re.find(text)?;
    let cleaned = m
        .as_str()
        .trim_end_matches(['.', ',', ';', ':', ')', ']']);
    (!cleaned.is_empty()).then(|| cleaned.to_string())
}

fn creator_from_name(full: &str) -> Option<serde_json::Value> {
    let clean = full.trim();
    if clean.is_empty() {
        return None;
    }
    if let Some((first, last)) = clean.rsplit_once(' ') {
        Some(serde_json::json!({
            "creatorType": "author",
            "firstName": first.trim(),
            "lastName": last.trim(),
        }))
    } else {
        Some(serde_json::json!({
            "creatorType": "author",
            "name": clean,
        }))
    }
}

fn lookup_crossref_work(msg: &serde_json::Value) -> LookedUpMeta {
    let title = msg["title"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let creators = msg["author"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|a| {
                    let family = a["family"].as_str().unwrap_or_default().trim();
                    let given = a["given"].as_str().unwrap_or_default().trim();
                    if !family.is_empty() {
                        Some(serde_json::json!({
                            "creatorType": "author",
                            "firstName": given,
                            "lastName": family,
                        }))
                    } else {
                        a["name"].as_str().and_then(creator_from_name)
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let date = ["published-print", "published-online", "issued", "created"]
        .iter()
        .find_map(|k| {
            let parts = msg[k]["date-parts"].as_array()?.first()?.as_array()?;
            let nums: Vec<String> = parts
                .iter()
                .filter_map(|n| n.as_u64().map(|v| format!("{v:02}")))
                .collect();
            if nums.is_empty() {
                None
            } else {
                let mut out = nums[0].trim_start_matches('0').to_string();
                if nums.len() >= 2 {
                    out.push('-');
                    out.push_str(&nums[1]);
                }
                if nums.len() >= 3 {
                    out.push('-');
                    out.push_str(&nums[2]);
                }
                Some(out)
            }
        });
    let doi = msg["DOI"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let url = msg["URL"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let publication_title = msg["container-title"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let abstract_note = msg["abstract"]
        .as_str()
        .map(|s| {
            regex::Regex::new(r"<[^>]+>")
                .map(|re| re.replace_all(s, " ").into_owned())
                .unwrap_or_else(|_| s.to_string())
        })
        .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|s| !s.is_empty());
    let item_type = match msg["type"].as_str().unwrap_or_default() {
        "proceedings-article" => Some("conferencePaper".to_string()),
        "posted-content" => Some("preprint".to_string()),
        _ => Some("journalArticle".to_string()),
    };
    let short_title = msg["short-title"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| title.as_deref().and_then(auto_short_title));
    let volume = msg["volume"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let issue = msg["issue"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let pages = msg["page"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let publisher = msg["publisher"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    LookedUpMeta {
        item_type,
        title,
        short_title,
        creators,
        date,
        doi,
        url,
        publication_title,
        volume,
        issue,
        pages,
        publisher,
        abstract_note,
        library_catalog: Some("DOI.org (Crossref)".into()),
        ..Default::default()
    }
}

fn title_words(s: &str) -> HashSet<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 3)
        .map(String::from)
        .collect()
}

fn title_matches(a: &str, b: &str) -> bool {
    let wa = title_words(a);
    let wb = title_words(b);
    if wa.len() < 2 || wb.len() < 2 {
        return false;
    }
    let overlap = wa.intersection(&wb).count();
    let denom = wa.len().max(wb.len());
    overlap * 100 >= denom * 75
}

/// Automatically retrieves bibliographic metadata for a PDF (like Zotero Desktop's
/// "Retrieve Metadata for PDF"): DOI → Crossref, arXiv ID → arXiv API, or title → Crossref.
fn retrieve_pdf_metadata(bytes: &[u8], parsed_title: &str) -> LookedUpMeta {
    let Ok(http) = reqwest::blocking::Client::builder()
        .user_agent("Readdikulus/0.2 (mailto:openpaper@sionic.ai)")
        .timeout(Duration::from_secs(6))
        .build()
    else {
        return LookedUpMeta::default();
    };
    let page1 = crate::pdfkit::first_page_text(bytes).unwrap_or_default();

    // 1. DOI lookup via Crossref.
    if let Some(doi) = find_doi_in_text(&page1) {
        if let Ok(mut u) = reqwest::Url::parse("https://api.crossref.org/works/") {
            if let Ok(mut segs) = u.path_segments_mut() {
                segs.pop_if_empty().push(&doi);
            }
            if let Ok(r) = http.get(u).send() {
                if r.status().is_success() {
                    let body = r.text().unwrap_or_default();
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&body) {
                        let meta = lookup_crossref_work(&v["message"]);
                        if meta.title.is_some() {
                            return meta;
                        }
                    }
                }
            }
        }
    }

    // 2. arXiv ID lookup via rich arXiv Atom API (+ Crossref when published DOI exists).
    if let Some(aid) = arxiv::find_id_in_text(&page1) {
        let meta = fetch_rich_arxiv_metadata(&aid);
        if meta.title.as_deref().is_some_and(|t| arxiv::title_is_on_page(t, &page1)) {
            return meta;
        }
    }

    // 3. Title search via Crossref when parsed title looks like a real paper title.
    let clean_title = parsed_title.trim();
    if title_words(clean_title).len() >= 3 {
        if let Ok(mut u) = reqwest::Url::parse("https://api.crossref.org/works") {
            u.query_pairs_mut()
                .append_pair("query.bibliographic", clean_title)
                .append_pair("rows", "1");
            if let Ok(r) = http.get(u).send() {
                if r.status().is_success() {
                    let body = r.text().unwrap_or_default();
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&body) {
                        if let Some(first) =
                            v["message"]["items"].as_array().and_then(|a| a.first())
                        {
                            let meta = lookup_crossref_work(first);
                            if meta
                                .title
                                .as_deref()
                                .is_some_and(|t| title_matches(clean_title, t))
                            {
                                return meta;
                            }
                        }
                    }
                }
            }
        }
    }

    LookedUpMeta::default()
}

fn norm_doi_cmp(doi: &str) -> String {
    doi.trim()
        .to_ascii_lowercase()
        .trim_start_matches("https://doi.org/")
        .trim_start_matches("http://doi.org/")
        .trim_start_matches("https://dx.doi.org/")
        .trim_start_matches("doi:")
        .trim()
        .to_string()
}

fn norm_title_cmp(t: &str) -> String {
    t.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// Checks the synced Zotero library for an already-existing paper matching `arxiv_id`, `doi`,
/// or normalized `title` so retrying after a transient upload failure never creates duplicates.
fn find_existing_zotero_item(
    items: &[ZoteroItem],
    arxiv_id: Option<&str>,
    doi: Option<&str>,
    title: &str,
) -> Option<ZoteroItem> {
    let bare_arxiv = arxiv_id.map(|a| a.split('v').next().unwrap_or(a).to_ascii_lowercase());
    let ndoi = doi.map(norm_doi_cmp).filter(|d| d.len() >= 6);
    let ntitle = norm_title_cmp(title);

    if let Some(ref ba) = bare_arxiv {
        if let Some(hit) = items.iter().find(|it| {
            it.arxiv_id
                .as_deref()
                .is_some_and(|x| x.split('v').next().unwrap_or(x).eq_ignore_ascii_case(ba))
        }) {
            return Some(hit.clone());
        }
    }
    if let Some(ref d) = ndoi {
        if let Some(hit) = items
            .iter()
            .find(|it| !it.doi.is_empty() && norm_doi_cmp(&it.doi) == *d)
        {
            return Some(hit.clone());
        }
    }
    if ntitle.len() >= 14 {
        if let Some(hit) = items.iter().find(|it| norm_title_cmp(&it.title) == ntitle) {
            return Some(hit.clone());
        }
    }
    None
}

/// Whether the attachment's file is on WebDAV or in Zotero's storage. An error when that can't be told.
fn attachment_has_file(api: &Api, settings: &Settings, webdav_pass: Option<&str>, attachment_key: &str) -> Result<bool, String> {
    if !settings.webdav_url.trim().is_empty() {
        match webdav_download_pdf(&settings.webdav_url, &settings.webdav_username, webdav_pass.unwrap_or_default(), attachment_key) {
            Ok(_) => return Ok(true),
            Err(WebDavDownloadErr::NotFound(_)) => {}
            Err(WebDavDownloadErr::Auth(e) | WebDavDownloadErr::Other(e)) => return Err(e),
        }
    }
    let r = api.send(api.get(&format!("items/{attachment_key}/file")))?;
    match r.code {
        200..=399 => Ok(true),
        404 => Ok(false),
        code => Err(zotero_error(code, &r.body)),
    }
}

/// Ensures `existing` is in all requested `collections` and has its PDF uploaded/cached locally
/// (reusing its existing attachment key if a previous WebDAV/Cloud upload failed).
#[allow(clippy::too_many_arguments)]
fn reuse_existing_zotero_item(
    library: &Library,
    store: &Store,
    api: &Api,
    user_id: &str,
    settings: &Settings,
    webdav_pass: Option<&str>,
    existing: &ZoteroItem,
    collections: &[String],
    pdf_bytes: Option<&[u8]>,
    safe_name: &str,
) -> Result<(String, String), String> {
    // Merge requested collections onto the existing item if any are missing.
    let missing_cols: Vec<String> = collections
        .iter()
        .filter(|c| valid_zotero_key(c) && !existing.collections.contains(c))
        .cloned()
        .collect();
    if !missing_cols.is_empty() {
        let mut next_cols = existing.collections.clone();
        next_cols.extend(missing_cols);
        let _ = update_item(
            library,
            store,
            &existing.key,
            UpdateItemInput {
                collections: Some(next_cols),
                force: true,
                ..Default::default()
            },
        );
    }

    let mut att_key = existing.attachment_key.clone().unwrap_or_default();
    if let Some(bytes) = pdf_bytes {
        if !att_key.is_empty() {
            // Re-populate local Zotero storage and upload if missing on local storage / WebDAV.
            // A file that is there is never replaced: it may be another edition, or hold marks.
            if !existing.has_local_pdf && !attachment_has_file(api, settings, webdav_pass, &att_key)? {
                let target_name = existing
                    .attachment_filename
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(safe_name);
                upload_attachment_file(
                    api,
                    settings,
                    webdav_pass,
                    &att_key,
                    target_name,
                    bytes,
                )
                .inspect_err(|_| forget_items(store, user_id))?;
            }
        } else {
            let att_payload = serde_json::json!({
                "itemType": "attachment",
                "parentItem": existing.key,
                "linkMode": "imported_file",
                "title": safe_name,
                "contentType": "application/pdf",
                "filename": safe_name,
                "charset": "",
                "note": "",
                "tags": [],
                "relations": {}
            });
            let ak = create_zotero_item(api, att_payload)?;
            upload_attachment_file(
                api,
                settings,
                webdav_pass,
                &ak,
                safe_name,
                bytes,
            )
            .inspect_err(|_| forget_items(store, user_id))?;
            att_key = ak;
        }
    }
    Ok((existing.key.clone(), att_key))
}

/// Adds a local PDF into the user's Zotero library first (parent item with auto-retrieved
/// bibliographic metadata + child PDF attachment + local Zotero storage + WebDAV/Cloud upload),
/// deduplicating against existing Zotero items, then saves it into Readdikulus linked to Zotero.
pub fn add_pdf_to_zotero(
    library: &Library,
    store: &Store,
    bytes: &[u8],
    filename: &str,
    fallback_title: &str,
    collections: &[String],
) -> Result<Meta, String> {
    let (api, user_id, settings) = connect(store)?;
    let webdav_pass = store.webdav_password();
    let (parsed, items) = std::thread::scope(|s| {
        let parsed = s.spawn(|| {
            pdf::parse_with_map(bytes).map(|(mut builder, map)| {
                if builder.title.is_empty() {
                    builder.title = fallback_title.to_string();
                }
                let looked_up = retrieve_pdf_metadata(bytes, &builder.title);
                (builder, map, looked_up)
            })
        });
        // Without it a paper that is there already would be added twice.
        let items = list_all_items(store, false);
        (parsed.join(), items)
    });
    let items = items?;
    let (mut builder, map, looked_up) = parsed.map_err(|_| "Couldn't read this PDF".to_string())??;
    if let Some(ref found_title) = looked_up.title {
        builder.title = found_title.clone();
    }
    let title = builder.title.clone();

    let safe_name = if filename.trim().is_empty() {
        "paper.pdf".to_string()
    } else {
        filename.trim().to_string()
    };
    let cols: Vec<String> = collections
        .iter()
        .filter(|c| valid_zotero_key(c))
        .cloned()
        .collect();

    let detected_arxiv = looked_up
        .archive_id
        .as_deref()
        .and_then(arxiv::parse_id)
        .or_else(|| looked_up.extra.as_deref().and_then(arxiv::find_id_in_text));
    let (item_key, att_key) = if let Some(existing) = find_existing_zotero_item(
        &items,
        detected_arxiv.as_deref(),
        looked_up.doi.as_deref(),
        &title,
    ) {
        reuse_existing_zotero_item(
            library,
            store,
            &api,
            &user_id,
            &settings,
            webdav_pass.as_deref(),
            &existing,
            &cols,
            Some(bytes),
            &safe_name,
        )?
    } else {
        let mut parent_obj = serde_json::Map::new();
        parent_obj.insert("collections".into(), serde_json::json!(cols));
        parent_obj.insert("tags".into(), serde_json::json!([]));
        parent_obj.insert("relations".into(), serde_json::json!({}));
        apply_looked_up_meta(&mut parent_obj, looked_up, &title);
        let parent_payload = serde_json::Value::Object(parent_obj);
        let ik = create_zotero_item(&api, parent_payload)?;

        let att_payload = serde_json::json!({
            "itemType": "attachment",
            "parentItem": ik,
            "linkMode": "imported_file",
            "title": safe_name,
            "contentType": "application/pdf",
            "filename": safe_name,
            "charset": "",
            "note": "",
            "tags": [],
            "relations": {}
        });
        let ak = create_zotero_item(&api, att_payload)?;
        upload_attachment_file(
            &api,
            &settings,
            webdav_pass.as_deref(),
            &ak,
            &safe_name,
            bytes,
        )
        .inspect_err(|_| forget_items(store, &user_id))?;
        (ik, ak)
    };

    let doc_id = format!("zotero-{}", item_key.to_ascii_lowercase());
    let doc = builder.finish(doc_id.clone(), &format!("zotero/{safe_name}"));
    let meta = crate::storage::save_read(library, &doc)?;
    if let Some(ref m) = map {
        let _ = library.set_pdf_map(&doc.id, m);
    }
    let _ = library.save_pdf(&doc.id, bytes);
    let zlink = ZoteroLink {
        user_id: user_id.clone(),
        item_key,
        attachment_key: att_key,
        collection_keys: cols,
        library_version: None,
        last_synced_at: Some(annotations::now_unix()),
        synced: None,
    };
    library.set_zotero_link(&doc.id, &zlink)?;
    if item_of(store, &doc_id).is_none() {
        forget_items(store, &user_id);
    }
    Ok(meta)
}

/// A paper that was put into Zotero.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Added {
    pub meta: Meta,
    /// The opened copies that became this paper; their IDs are gone.
    pub moved: Vec<String>,
}

/// The PDF of an arXiv paper: the one here already, or else from arXiv.
fn arxiv_pdf(library: &Library, id: &str) -> Option<Vec<u8>> {
    let here = library.pdf_cache_path(&format!("arxiv-{}", id.replace('/', "_"))).ok().and_then(|p| std::fs::read(p).ok());
    if let Some(bytes) = here.filter(|b| looks_like_pdf_bytes(b)) {
        return Some(bytes);
    }
    let r = download_http().ok()?.get(format!("https://arxiv.org/pdf/{id}.pdf")).send().ok()?;
    if !r.status().is_success() {
        return None;
    }
    r.bytes().ok().filter(|b| b.starts_with(b"%PDF")).map(|b| b.to_vec())
}

/// Fetches a paper from arXiv / DOI / link, enriches it with full Zotero-parity metadata,
/// adds it to Zotero (reusing any existing matching Zotero item so retries never duplicate),
/// writes the PDF to local Zotero storage & uploads to WebDAV/Cloud, and saves it locally.
pub fn add_arxiv_to_zotero(
    library: &Library,
    store: &Store,
    input: &str,
    collections: &[String],
) -> Result<Added, String> {
    let (api, user_id, settings) = connect(store)?;
    let webdav_pass = store.webdav_password();
    // A paper opened before is added as it is, so its translation and marks still fit its text.
    let opened = arxiv::parse_id(input)
        .and_then(|id| library.doc(&format!("arxiv-{}", id.replace('/', "_"))).ok())
        .filter(|d| !is_unread(d));
    // What takes the network is asked for at the same time, as far as it is known what to ask for.
    let named = arxiv::parse_id(input);
    let rich = |id: Option<&str>| match (id, find_doi_in_text(input)) {
        // Zotero-parity metadata: authors, abstract, date, DOI, venue, categories, short title.
        (Some(id), _) => fetch_rich_arxiv_metadata(id),
        (None, Some(doi)) => reqwest::blocking::Client::builder()
            .user_agent("Readdikulus/0.8 (mailto:openpaper@sionic.ai)")
            .timeout(Duration::from_secs(8))
            .build()
            .ok()
            .and_then(|c| lookup_crossref_by_doi(&c, &doi))
            .unwrap_or_default(),
        (None, None) => LookedUpMeta::default(),
    };
    let (doc, items, early) = std::thread::scope(|s| {
        let early = named.as_deref().map(|id| {
            let rich = &rich;
            (s.spawn(move || rich(Some(id))), s.spawn(move || arxiv_pdf(library, id)))
        });
        let doc = s.spawn(move || match opened {
            Some(d) => Ok(d.as_ref().clone()),
            None => link::fetch(input),
        });
        // Without it a paper that is there already would be added twice.
        let items = list_all_items(store, false);
        let early = early.map(|(rich, pdf)| (rich.join().unwrap_or_default(), pdf.join().ok().flatten()));
        (doc.join(), items, early)
    });
    let items = items?;
    let mut doc = doc.map_err(|_| "Couldn't read this paper".to_string())??;

    let arxiv_id = named
        .or_else(|| doc.id.strip_prefix("arxiv-").map(|s| s.replace('_', "/")))
        .or_else(|| arxiv::find_id_in_text(&doc.source));
    // The PDF is attached in Zotero, kept in ~/Zotero/storage, and read for where its text is.
    let (mut looked_up, pdf_bytes) = early.unwrap_or_else(|| {
        std::thread::scope(|s| {
            let pdf = s.spawn(|| arxiv_pdf(library, arxiv_id.as_deref()?));
            (rich(arxiv_id.as_deref()), pdf.join().ok().flatten())
        })
    });
    if looked_up.title.is_none() && !doc.title.trim().is_empty() {
        looked_up.title = Some(doc.title.clone());
    }
    if looked_up.url.is_none() && input.trim().starts_with("http") {
        looked_up.url = Some(input.trim().to_string());
    }
    if let Some(ref t) = looked_up.title {
        if doc.title.trim().is_empty() || doc.title.starts_with("arXiv:") {
            doc.title = t.clone();
        }
    }

    let cols: Vec<String> = collections
        .iter()
        .filter(|c| valid_zotero_key(c))
        .cloned()
        .collect();
    let safe_name = match arxiv_id.as_deref() {
        Some(aid) => format!("{}.pdf", aid.replace('/', "_")),
        None => "paper.pdf".to_string(),
    };

    // Deduplicate against existing Zotero library items (even after a failed previous WebDAV upload).
    let put = || -> Result<(String, String), String> {
        if let Some(existing) = find_existing_zotero_item(
            &items,
            arxiv_id.as_deref(),
            looked_up.doi.as_deref(),
            &doc.title,
        ) {
            reuse_existing_zotero_item(
                library,
                store,
                &api,
                &user_id,
                &settings,
                webdav_pass.as_deref(),
                &existing,
                &cols,
                pdf_bytes.as_deref(),
                &safe_name,
            )
        } else {
            let mut parent_obj = serde_json::Map::new();
            parent_obj.insert("collections".into(), serde_json::json!(cols));
            parent_obj.insert("tags".into(), serde_json::json!([]));
            parent_obj.insert("relations".into(), serde_json::json!({}));
            apply_looked_up_meta(&mut parent_obj, looked_up, &doc.title);
            let parent_payload = serde_json::Value::Object(parent_obj);
            let ik = create_zotero_item(&api, parent_payload)?;

            let mut ak_out = String::new();
            if let Some(ref bytes) = pdf_bytes {
                let att_name = match arxiv_id.as_deref() {
                    Some(aid) => format!("{}.pdf", aid.replace('/', "_")),
                    None => format!("{ik}.pdf"),
                };
                let att_payload = serde_json::json!({
                    "itemType": "attachment",
                    "parentItem": ik,
                    "linkMode": "imported_file",
                    "title": att_name,
                    "contentType": "application/pdf",
                    "filename": att_name,
                    "charset": "",
                    "note": "",
                    "tags": [],
                    "relations": {}
                });
                let ak = create_zotero_item(&api, att_payload)?;
                upload_attachment_file(
                    &api,
                    &settings,
                    webdav_pass.as_deref(),
                    &ak,
                    &att_name,
                    bytes,
                )
                .inspect_err(|_| forget_items(store, &user_id))?;
                ak_out = ak;
            }
            Ok((ik, ak_out))
        }
    };
    // The PDF is read while it is sent.
    let (put, pdf_map_opt) = std::thread::scope(|s| {
        let map = s.spawn(|| pdf_bytes.as_deref().and_then(pdfmap::from_pdf_bytes));
        (put(), map.join().ok().flatten())
    });
    let (item_key, att_key) = put?;
    let doc_id = format!("zotero-{}", item_key.to_ascii_lowercase());
    let old_id = doc.id.clone();
    doc.id = doc_id.clone();
    let meta = crate::storage::save_read(library, &doc)?;
    if let Some(ref m) = pdf_map_opt {
        let _ = library.set_pdf_map(&doc.id, m);
    }
    if let Some(ref bytes) = pdf_bytes {
        let _ = library.save_pdf(&doc.id, bytes);
    }
    let zlink = ZoteroLink {
        user_id: user_id.clone(),
        item_key: item_key.clone(),
        attachment_key: if att_key.is_empty() { item_key } else { att_key },
        collection_keys: cols,
        library_version: None,
        last_synced_at: Some(annotations::now_unix()),
        synced: None,
    };
    library.set_zotero_link(&doc.id, &zlink)?;
    if item_of(store, &doc_id).is_none() {
        forget_items(store, &user_id);
    }
    let mut copies = arxiv_id.as_deref().map(|a| library.arxiv_copies(a)).unwrap_or_default();
    if !copies.contains(&old_id) {
        copies.push(old_id);
    }
    copies.retain(|id| library.move_paper(id, &doc_id));
    Ok(Added { meta, moved: copies })
}

/// Saves an already-open local/arXiv paper into Zotero (reusing any existing Zotero entry) and
/// links its local translations, notes, and annotations to the Zotero item.
pub fn add_existing_doc_to_zotero(
    library: &Library,
    store: &Store,
    doc_id: &str,
    collections: &[String],
) -> Result<Added, String> {
    let doc = library.doc(doc_id)?;
    let arxiv_id = doc_id
        .strip_prefix("arxiv-")
        .map(|s| s.replace('_', "/"))
        .or_else(|| arxiv::find_id_in_text(&doc.source));
    let mut added = if let Some(ref aid) = arxiv_id {
        add_arxiv_to_zotero(library, store, aid, collections)?
    } else if let Ok(bytes) = resolve_pdf_bytes_for_doc(library, store, doc_id) {
        let fname = format!("{}.pdf", doc_id.replace('/', "_"));
        Added { meta: add_pdf_to_zotero(library, store, &bytes, &fname, &doc.title, collections)?, moved: Vec::new() }
    } else {
        return Err("Couldn't find an arXiv ID or PDF to upload to Zotero".into());
    };
    if library.move_paper(doc_id, &added.meta.id) {
        added.moved.push(doc_id.to_string());
    }
    Ok(added)
}

/// The Zotero item of a paper just added, as the library lists it. `None` when Zotero can't be asked now.
pub fn item_of(store: &Store, doc_id: &str) -> Option<ZoteroItem> {
    fetch_item(store, &doc_id.strip_prefix("zotero-")?.to_ascii_uppercase())
}

/// Asks Zotero for one item and puts it into the saved list. A file added to an item doesn't count as a
/// change of the item, so asking for what changed would miss it.
fn fetch_item(store: &Store, item_key: &str) -> Option<ZoteroItem> {
    if !valid_zotero_key(item_key) {
        return None;
    }
    let (api, user_id, settings) = connect(store).ok()?;
    let mut item = parse_zotero_item_fast(&api.object(&format!("items/{item_key}")).ok()??, &local_storage_key_set(&settings.local_dir))?;
    let path = store.index_path(&user_id);
    let saved = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice::<DiskLibraryIndex>(&b).ok());
    if let Some(mut index) = saved.filter(|i| i.format == INDEX_FORMAT) {
        index.give_files([&mut item], &local_storage_key_set(&settings.local_dir));
        index.items.retain(|it| it.key != item.key);
        index.items.insert(0, item.clone());
        if let Ok(bytes) = serde_json::to_vec(&index) {
            let _ = write_private(&path, &bytes);
        }
    }
    invalidate_api_cache();
    Some(item)
}

/// Has the whole list read anew next time. For an item left half added: it must be found as it is, or
/// the next try would give it a second file.
fn forget_items(store: &Store, user_id: &str) {
    invalidate_api_cache();
    let _ = std::fs::remove_file(store.index_path(user_id));
}

/// Resolves the original PDF file path on disk for `doc_id`, fetching & caching it from local
/// Zotero storage, WebDAV, Zotero Cloud, or arXiv if needed.
pub fn resolve_pdf_file_for_doc(
    library: &Library,
    store: &Store,
    doc_id: &str,
) -> Result<PathBuf, String> {
    let cache_path = library.pdf_cache_path(doc_id)?;
    if cache_path.is_file() {
        // Only its start: the file is read in full right after this.
        let mut head = Vec::new();
        let read = std::fs::File::open(&cache_path).and_then(|f| std::io::Read::read_to_end(&mut std::io::Read::take(f, 4096), &mut head));
        if read.is_ok() && looks_like_pdf_bytes(&head) {
            return Ok(cache_path);
        }
    }

    // 1. Check Zotero link: local storage directly (zero copy), else WebDAV / Cloud / linked file.
    if let Some(link) = library.zotero_link(doc_id) {
        let settings = store.settings();
        if valid_zotero_key(&link.attachment_key) {
            if let Some(local_path) = find_local_pdf(&settings.local_dir, &link.attachment_key) {
                return Ok(local_path);
            }
        }
        if let Ok((user_id, key, settings)) = require_auth(store) {
            let webdav_pass = store.webdav_password();
            if valid_zotero_key(&link.attachment_key) {
                if let Ok((bytes, _)) = load_attachment_pdf(
                    &user_id,
                    &key,
                    &settings,
                    webdav_pass.as_deref(),
                    &link.attachment_key,
                ) {
                    if looks_like_pdf_bytes(&bytes) {
                        library.save_pdf(doc_id, &bytes)?;
                        return Ok(cache_path);
                    }
                }
            }
            if let Ok(http) = authed_http() {
                let api = Api::new(http, &api_base(), &user_id, &key);
                if let Ok(Some((cands, _))) = find_pdf_attachments(&api, &link.item_key, &settings.local_dir, None) {
                    for cand in cands {
                        if cand.link_mode == "linked_file" {
                            if let Some(p) = cand
                                .local_path
                                .as_deref()
                                .and_then(|p| resolve_linked_pdf_path(p, &settings.local_dir))
                            {
                                return Ok(p);
                            }
                        } else if cand.link_mode != "linked_url" {
                            if let Some(lp) = find_local_pdf(&settings.local_dir, &cand.key) {
                                return Ok(lp);
                            }
                            if let Ok((bytes, _)) = load_attachment_pdf(
                                &user_id,
                                &key,
                                &settings,
                                webdav_pass.as_deref(),
                                &cand.key,
                            ) {
                                if looks_like_pdf_bytes(&bytes) {
                                    library.save_pdf(doc_id, &bytes)?;
                                    return Ok(cache_path);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Fallback: arXiv PDF when this doc comes from arXiv.
    let arxiv_id = doc_id
        .strip_prefix("arxiv-")
        .map(|s| s.replace('_', "/"))
        .or_else(|| {
            library
                .doc(doc_id)
                .ok()
                .and_then(|d| arxiv::find_id_in_text(&d.source).or_else(|| arxiv::parse_id(&d.source)))
        });
    if let Some(aid) = arxiv_id {
        let pdf_url = format!("https://arxiv.org/pdf/{aid}.pdf");
        if let Ok(http) = download_http() {
            if let Ok(resp) = http.get(&pdf_url).send() {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes() {
                        if looks_like_pdf_bytes(&bytes) {
                            library.save_pdf(doc_id, &bytes)?;
                            return Ok(cache_path);
                        }
                    }
                }
            }
        }
    }

    Err("Original PDF is not available for this paper".into())
}

/// Loads raw PDF bytes for `doc_id` (using local Zotero storage or cached `.source.pdf`).
pub fn resolve_pdf_bytes_for_doc(
    library: &Library,
    store: &Store,
    doc_id: &str,
) -> Result<Vec<u8>, String> {
    let path = resolve_pdf_file_for_doc(library, store, doc_id)?;
    std::fs::read(&path).map_err(|_| "Couldn't read the PDF file".to_string())
}

/// The source of a paper read again from its attachment, until it gets back the one it had.
pub const RESTORED: &str = "zotero/restored.pdf";

/// Re-parses a linked Zotero attachment PDF (local storage → WebDAV → cloud) to recover figures
/// after a user cleared the local figure image cache. Prefers arXiv HTML when the PDF carries an
/// arXiv stamp so HTML figure blocks match 1:1.
pub fn fetch_pdf_doc_for_link(
    store: &Store,
    link: &ZoteroLink,
) -> Result<crate::model::Doc, String> {
    if link.attachment_key.is_empty() {
        return Err("No Zotero PDF attachment linked".into());
    }
    let settings = store.settings();
    let user_id = if !link.user_id.is_empty() {
        link.user_id.clone()
    } else {
        settings.user_id.trim().to_string()
    };
    let key = store.key().unwrap_or_default();
    let webdav_pass = store.webdav_password();
    let (bytes, _) = load_attachment_pdf(
        &user_id,
        &key,
        &settings,
        webdav_pass.as_deref(),
        &link.attachment_key,
    )?;
    if let Some(html_doc) = crate::pdfkit::first_page_text(&bytes)
        .and_then(|p1| arxiv::fetch_for_first_page(&p1))
    {
        return Ok(html_doc);
    }
    let (builder, _) = pdf::parse_with_map(&bytes)?;
    Ok(builder.finish(
        format!("zotero-{}", link.item_key.to_ascii_lowercase()),
        RESTORED,
    ))
}

/// Changes tags or collections from `was` to `now` on top of what Zotero has: what was added and taken away here, and
/// nothing else. Without `was` all of them are replaced. `None` when there is nothing to change.
fn edited_list(there: &serde_json::Value, now: &[String], was: Option<&[String]>, name: impl Fn(&serde_json::Value) -> Option<&str>, make: impl Fn(&str) -> serde_json::Value) -> Option<serde_json::Value> {
    let has = |list: &[String], x: &str| list.iter().any(|y| y == x);
    let old = there.as_array().cloned().unwrap_or_default();
    // Those that stay keep all that Zotero knows of them, such as that a tag was added by itself.
    let mut out: Vec<serde_json::Value> = old.iter().filter(|v| name(v).is_some_and(|x| has(now, x) || was.is_some_and(|w| !has(w, x)))).cloned().collect();
    for x in now.iter().filter(|x| was.is_none_or(|w| !has(w, x))) {
        if !out.iter().any(|v| name(v) == Some(x)) {
            out.push(make(x));
        }
    }
    (out != old).then(|| out.into())
}

fn edited_tags(there: &serde_json::Value, now: &[String], was: Option<&[String]>) -> Option<serde_json::Value> {
    edited_list(there, now, was, |v| v["tag"].as_str(), |t| serde_json::json!({ "tag": t }))
}

fn edited_collections(there: &serde_json::Value, now: &[String], was: Option<&[String]>) -> Option<serde_json::Value> {
    edited_list(there, now, was, |v| v.as_str(), |c| c.into())
}

fn clean_tags(tags: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    tags.iter().map(|t| t.trim().to_string()).filter(|t| !t.is_empty() && seen.insert(t.to_lowercase())).collect()
}

/// What has to be changed of an item for this edit, or its conflict with what was changed in Zotero meanwhile.
fn item_changes(there: &serde_json::Value, edit: &UpdateItemInput) -> Result<Option<serde_json::Value>, PushError> {
    let conflict = || {
        let seen = parse_zotero_item_fast(there, &HashSet::new()).and_then(|it| serde_json::to_string(&it).ok()).unwrap_or_default();
        Err(PushError::Refused(format!("CONFLICT::{seen}")))
    };
    let was = edit.was.as_deref();
    let version = version_of(there);
    if !edit.force && was.is_none() && edit.expected_version.is_some_and(|exp| exp > 0 && version > 0 && exp != version) {
        return conflict();
    }
    let data = &there["data"];
    let shown = parse_zotero_item_fast(there, &HashSet::new());
    let shown = |of: fn(&ZoteroItem) -> &str| shown.as_ref().map(of).unwrap_or_default().to_string();
    // A PDF without a parent has a title, tags and collections, but no bibliographic fields.
    let bibliographic = data["itemType"] != "attachment";
    let mut out = serde_json::Map::new();
    let fields: [(&str, &Option<String>, Option<&Option<String>>, String, bool); 5] = [
        ("title", &edit.title, was.map(|w| &w.title), shown(|i| &i.title), edit.title.as_deref().is_some_and(|t| !t.trim().is_empty())),
        ("shortTitle", &edit.short_title, was.map(|w| &w.short_title), shown(|i| &i.short_title), bibliographic),
        // The year alone is shown of a date: the rest of it stays unless the year is another.
        ("date", &edit.year, was.map(|w| &w.year), shown(|i| &i.year), bibliographic),
        ("DOI", &edit.doi, was.map(|w| &w.doi), shown(|i| &i.doi), data.get("DOI").is_some()),
        ("url", &edit.url, was.map(|w| &w.url), shown(|i| &i.url), data.get("url").is_some()),
    ];
    for (field, now, before, there, can) in fields {
        let Some(now) = now.as_deref().map(str::trim).filter(|_| can) else { continue };
        let before = before.and_then(|b| b.as_deref()).map(str::trim);
        if before == Some(now) || there == now {
            continue;
        }
        if !edit.force && before.is_some_and(|b| b != there) {
            return conflict();
        }
        if data.get(field).is_some() || !now.is_empty() {
            out.insert(field.into(), now.into());
        }
    }
    if let Some(tags) = &edit.tags {
        let before = was.and_then(|w| w.tags.as_deref()).map(clean_tags);
        out.extend(edited_tags(&data["tags"], &clean_tags(tags), before.as_deref()).map(|v| ("tags".to_string(), v)));
    }
    if let Some(cols) = &edit.collections {
        let cols: Vec<String> = cols.iter().filter(|c| valid_zotero_key(c)).cloned().collect();
        let before = was.and_then(|w| w.collections.as_deref());
        out.extend(edited_collections(&data["collections"], &cols, before).map(|v| ("collections".to_string(), v)));
    }
    Ok((!out.is_empty()).then(|| out.into()))
}

/// Updates metadata, tags, and collections of a Zotero item. Only what was changed here is written, on top of what
/// Zotero has by then. A field that was changed to something else there meanwhile is a conflict, unless `force`.
pub fn update_item(
    library: &Library,
    store: &Store,
    item_key: &str,
    patch: UpdateItemInput,
) -> Result<ZoteroItem, String> {
    if !valid_zotero_key(item_key) {
        return Err("Invalid Zotero item key".into());
    }
    let (api, user_id, settings) = connect(store)?;
    let path = format!("items/{item_key}");
    let mut written = false;
    let mut item = zapi::change(&api, &path, |there| {
        let changes = item_changes(there, &patch)?;
        written |= changes.is_some();
        Ok(changes)
    })?;
    invalidate_api_cache();
    if written {
        // Zotero works some fields out anew. The change is made, whether that can be read now or not.
        match api.object(&path) {
            Ok(Some(now)) => item = now,
            _ => item["meta"]["parsedDate"] = serde_json::Value::Null,
        }
    }
    let mut parsed = parse_zotero_item_fast(&item, &local_storage_key_set(&settings.local_dir))
        .ok_or_else(|| "Couldn't parse the updated Zotero item".to_string())?;

    // Update local paper title if already downloaded.
    if patch.title.is_some() {
        let doc_id = format!("zotero-{}", item_key.to_ascii_lowercase());
        if let Ok(mut doc) = library.doc(&doc_id).map(|d| d.as_ref().clone()) {
            if doc.title != parsed.title {
                doc.title = parsed.title.clone();
                let _ = library.save(&doc);
            }
        }
    }
    give_saved_files(store, &user_id, &settings.local_dir, std::slice::from_mut(&mut parsed));
    upsert_disk_index(store, &user_id, &parsed);
    Ok(parsed)
}

/// Puts items into Zotero's trash. Returns which are there or gone now, and why the first of the others isn't.
fn trash(api: &Api, keys: &[String]) -> Result<(Vec<String>, Option<String>), PushError> {
    let done = zapi::change_all(api, keys, |it| (!in_trash(it)).then(|| serde_json::json!({ "deleted": 1 })))?;
    let mut gone = done.gone;
    gone.extend(done.items.iter().filter_map(|it| it["key"].as_str().map(String::from)));
    Ok((gone, done.refused.into_iter().next().map(|(_, e)| e.message())))
}

/// Moves a Zotero item to the Zotero Trash (`deleted: 1`) and removes its local OpenPaper cache.
pub fn delete_item(library: &Library, store: &Store, item_key: &str) -> Result<(), String> {
    if !valid_zotero_key(item_key) {
        return Err("Invalid Zotero item key".into());
    }
    batch_delete_items(library, store, vec![item_key.to_string()]).map(|_| ())
}

/// Raise when the index has to be made from scratch. 1: PDFs without a parent item are in it.
const INDEX_FORMAT: u32 = 1;

#[derive(Serialize, Deserialize, Clone, Default)]
struct DiskLibraryIndex {
    #[serde(default)]
    format: u32,
    version: u64,
    items: Vec<ZoteroItem>,
    /// Versions of what Zotero lists but the library doesn't show, such as a web page saved without a parent
    /// item. Without them they would look new each time.
    #[serde(default)]
    others: HashMap<String, u64>,
    /// The PDFs of the items, by their own key. Zotero names an item's PDF with the item only while the file is in
    /// its own storage, so with WebDAV or files kept on this Mac it has to be found here.
    #[serde(default)]
    files: HashMap<String, PdfFile>,
    /// The version of the library `files` was read at, 0 before the first time.
    #[serde(default)]
    files_version: u64,
}

#[derive(Serialize, Deserialize, Clone)]
struct PdfFile {
    parent: String,
    name: String,
    added: String,
    /// The file is in Zotero's own storage.
    cloud: bool,
}

impl PdfFile {
    /// `None` for what is no PDF, is only a link, or belongs to no item.
    fn of(v: &serde_json::Value) -> Option<Self> {
        let data = &v["data"];
        let text = |k: &str| data[k].as_str().unwrap_or_default().trim();
        let name = if text("filename").is_empty() { text("title") } else { text("filename") };
        let kind = text("contentType");
        let pdf = kind.eq_ignore_ascii_case("application/pdf") || kind.is_empty() && name.to_ascii_lowercase().ends_with(".pdf");
        let stored = !matches!(text("linkMode"), "linked_url" | "linked_file");
        (pdf && stored && !text("parentItem").is_empty() && data["deleted"] != 1 && data["deleted"] != true).then(|| Self {
            parent: text("parentItem").into(),
            name: name.into(),
            added: text("dateAdded").into(),
            cloud: v["links"]["enclosure"].is_object(),
        })
    }
}

impl DiskLibraryIndex {
    /// Gives items their PDFs: one that is on this Mac, else the one Zotero names or that was there first.
    fn give_files<'a>(&self, items: impl IntoIterator<Item = &'a mut ZoteroItem>, local_keys: &HashSet<String>) {
        let mut of: HashMap<&str, Vec<(&String, &PdfFile)>> = HashMap::new();
        for (k, f) in &self.files {
            of.entry(f.parent.as_str()).or_default().push((k, f));
        }
        for it in items {
            let named = it.attachment_key.clone();
            let best = of.get(it.key.as_str()).and_then(|all| {
                all.iter().min_by_key(|(k, f)| (!local_keys.contains(*k), named.as_ref() != Some(*k), f.added.as_str(), k.as_str()))
            });
            if let Some((k, f)) = best {
                it.attachment_key = Some((*k).clone());
                it.attachment_filename = Some(f.name.clone()).filter(|n| !n.is_empty());
                it.has_cloud_pdf = f.cloud || it.has_cloud_pdf && named.as_ref() == Some(*k);
            }
            it.has_local_pdf = it.attachment_key.as_deref().is_some_and(|k| local_keys.contains(k));
        }
    }
}

/// Gives items that were just read from Zotero the PDFs the saved list knows of.
fn give_saved_files(store: &Store, user_id: &str, local_dir: &str, items: &mut [ZoteroItem]) {
    let saved = std::fs::read(store.index_path(user_id)).ok().and_then(|b| serde_json::from_slice::<DiskLibraryIndex>(&b).ok());
    if let Some(index) = saved {
        index.give_files(items, &local_storage_key_set(local_dir));
    }
}

/// How many requests are sent to Zotero at the same time.
const AT_ONCE: usize = 4;

/// What Zotero answered to a request for a list.
struct Listed {
    /// 304: nothing in the library changed since the version that was asked about.
    unchanged: bool,
    version: u64,
    total: usize,
    body: serde_json::Value,
}

/// The user's library in Zotero, to read lists from.
struct LibraryReader<'a>(&'a Api);

impl LibraryReader<'_> {
    /// Asks for a list.
    fn get(&self, path: &str, unless_since: Option<u64>) -> Result<Listed, String> {
        let mut req = self.0.get(path);
        if let Some(v) = unless_since {
            req = req.header("If-Modified-Since-Version", v.to_string());
        }
        let r = self.0.send(req)?;
        let (version, total) = (r.version.unwrap_or(0), r.total.unwrap_or(0));
        match r.code {
            304 => Ok(Listed { unchanged: true, version, total, body: serde_json::Value::Null }),
            200..=299 => Ok(Listed { unchanged: false, version, total, body: r.json()? }),
            code => Err(zotero_error(code, &r.body)),
        }
    }

    /// Asks for several lists, a few at a time. All of them, or an error.
    fn get_all(&self, paths: &[String]) -> Result<Vec<Listed>, String> {
        let next = std::sync::atomic::AtomicUsize::new(0);
        let work = || {
            let mut got = Vec::new();
            while let Some(path) = paths.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed)) {
                match self.get(path, None) {
                    Ok(l) => got.push(l),
                    Err(e) => {
                        // The others needn't go on.
                        next.store(paths.len(), std::sync::atomic::Ordering::Relaxed);
                        return Err(e);
                    }
                }
            }
            Ok(got)
        };
        std::thread::scope(|s| {
            let workers: Vec<_> = (0..paths.len().min(AT_ONCE)).map(|_| s.spawn(work)).collect();
            let mut all = Vec::new();
            for w in workers {
                all.extend(w.join().map_err(|_| "Couldn't read Zotero items".to_string())??);
            }
            Ok(all)
        })
    }

    /// The attachments that were added or changed since `since`, all of them for 0, and the keys of those there are.
    /// `None` when nothing changed. Zotero doesn't count a new file as a change of its item.
    fn files_since(&self, since: u64) -> Result<Option<FilesChange>, String> {
        let known = (since > 0).then_some(since);
        let path = |start: usize| format!("items?itemType=attachment&since={since}&limit=100&start={start}");
        let (first, there) = std::thread::scope(|s| {
            let there = s.spawn(|| self.get("items?format=versions&itemType=attachment", known));
            (self.get(&path(0), known), there.join().unwrap_or_else(|_| Err("Couldn't read Zotero items".into())))
        });
        let (first, there) = (first?, there?);
        if first.unchanged && there.unchanged {
            return Ok(None);
        }
        // Something changed between the two: both are asked anew the next time.
        if first.unchanged || there.unchanged {
            return Err("The library changed while it was read".into());
        }
        let rest: Vec<String> = (100..first.total).step_by(100).map(path).collect();
        let mut lists = self.get_all(&rest)?;
        // Pages of different states don't fit together: some would be missing.
        if lists.iter().any(|l| l.version != first.version) {
            return Err("The library changed while it was read".into());
        }
        let version = first.version.min(there.version);
        lists.push(first);
        let changed = lists.into_iter().filter_map(|l| match l.body {
            serde_json::Value::Array(a) => Some(a),
            _ => None,
        });
        Ok(Some(FilesChange {
            version,
            changed: changed.flatten().collect(),
            there: versions_of(&there.body)?.into_keys().collect(),
        }))
    }
}

struct FilesChange {
    version: u64,
    changed: Vec<serde_json::Value>,
    there: HashSet<String>,
}

/// Reads `{"KEY": version}`. An empty list may come as [] instead of {}.
fn versions_of(body: &serde_json::Value) -> Result<HashMap<String, u64>, String> {
    match body {
        serde_json::Value::Object(all) => Ok(all.iter().filter_map(|(k, v)| Some((k.clone(), v.as_u64()?))).collect()),
        serde_json::Value::Array(none) if none.is_empty() => Ok(HashMap::new()),
        _ => Err("Couldn't read Zotero items".into()),
    }
}

/// All papers of the library. Zotero is asked for the versions of everything in it, which is one short answer, and
/// only what is new or has another version is read, several requests at a time. What is not in that answer was
/// deleted or is in the trash. `force_full` reads every paper anew.
pub fn list_all_items(store: &Store, force_full: bool) -> Result<Vec<ZoteroItem>, String> {
    // One at a time: whoever comes meanwhile finds the work done and is told so by one short answer.
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let (api, user_id, settings) = connect(store)?;
    let zotero = LibraryReader(&api);
    let local_keys = local_storage_key_set(&settings.local_dir);
    let idx_path = store.index_path(&user_id);

    let kept = api_cache().lock().ok().and_then(|c| c.all_items.get(&user_id).cloned());
    let mut index = kept
        .or_else(|| serde_json::from_slice::<DiskLibraryIndex>(&std::fs::read(&idx_path).ok()?).ok())
        .filter(|i| i.format == INDEX_FORMAT && i.version > 0)
        .unwrap_or_default();
    if force_full {
        index = DiskLibraryIndex::default();
    }
    let since = (index.version > 0).then_some(index.version);
    let files_since = index.files_version;
    let mut changed = false;
    // The papers and their files are read at the same time.
    let files = std::thread::scope(|s| {
        let files = s.spawn(|| zotero.files_since(files_since));
        let papers = (|| -> Result<(), String> {
            let listed = zotero.get("items/top?format=versions&itemType=-note", since)?;
            if listed.unchanged {
                return Ok(());
            }
            let versions = versions_of(&listed.body)?;
            index.items.retain(|it| versions.contains_key(&it.key));
            index.others.retain(|k, _| versions.contains_key(k));
            let stale: Vec<&str> = {
                let mut have: HashMap<&str, u64> = index.items.iter().map(|it| (it.key.as_str(), it.version)).collect();
                have.extend(index.others.iter().map(|(k, v)| (k.as_str(), *v)));
                versions.iter().filter(|(k, v)| valid_zotero_key(k) && have.get(k.as_str()) != Some(v)).map(|(k, _)| k.as_str()).collect()
            };
            let paths: Vec<String> = stale.chunks(50).map(|keys| format!("items?limit=50&itemKey={}", keys.join(","))).collect();
            let mut fresh = HashMap::new();
            for v in zotero.get_all(&paths)?.iter().filter_map(|l| l.body.as_array()).flatten() {
                let Some(k) = v["key"].as_str() else { continue };
                match parse_zotero_item_fast(v, &local_keys) {
                    Some(it) => {
                        index.others.remove(k);
                        fresh.insert(k.to_string(), it);
                    }
                    None => {
                        index.others.insert(k.to_string(), v["version"].as_u64().unwrap_or(0));
                    }
                }
            }
            index.items.retain(|it| !fresh.contains_key(&it.key) && !index.others.contains_key(&it.key));
            index.items.extend(fresh.into_values());
            index.items.sort_by(|a, b| b.date_modified.cmp(&a.date_modified).then_with(|| a.key.cmp(&b.key)));
            index.format = INDEX_FORMAT;
            // What changed while it was read is asked for next time.
            index.version = listed.version;
            changed = true;
            Ok(())
        })();
        let files = files.join().unwrap_or_else(|_| Err("Couldn't read Zotero items".into()));
        papers.map(|()| files)
    })?;
    // Without the files the papers are still right; the files are asked for again the next time.
    if let Ok(Some(read)) = files {
        index.files.retain(|k, _| read.there.contains(k));
        for v in &read.changed {
            let Some(k) = v["key"].as_str() else { continue };
            match PdfFile::of(v) {
                Some(f) => index.files.insert(k.to_string(), f),
                None => index.files.remove(k),
            };
        }
        // An item whose PDF was deleted has none, or the next one.
        for it in index.items.iter_mut().filter(|it| it.item_type != "attachment") {
            if it.attachment_key.as_ref().is_some_and(|k| !read.there.contains(k)) {
                it.attachment_key = None;
                it.attachment_filename = None;
                it.has_cloud_pdf = false;
            }
        }
        index.files_version = read.version;
        changed = true;
    }
    let mut items = std::mem::take(&mut index.items);
    index.give_files(&mut items, &local_keys);
    index.items = items;
    if changed && index.version > 0 {
        if let Ok(bytes) = serde_json::to_vec(&index) {
            let _ = write_private(&idx_path, &bytes);
        }
    }
    let items = index.items.clone();
    if let Ok(mut c) = api_cache().lock() {
        c.all_items.insert(user_id, index);
    }
    Ok(items)
}

/// Changes collections and/or tags of many Zotero items. One that Zotero refuses doesn't hold up the others; it is told
/// when they are done.
pub fn batch_modify_items(store: &Store, input: BatchModifyInput) -> Result<Vec<ZoteroItem>, String> {
    let keys: Vec<String> = input
        .item_keys
        .into_iter()
        .filter(|k| valid_zotero_key(k))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if keys.is_empty() {
        return Ok(Vec::new());
    }
    if let Some(ref c) = input.add_collection {
        if !valid_zotero_key(c) {
            return Err("Invalid Zotero collection key".into());
        }
    }
    if let Some(ref c) = input.remove_collection {
        if !valid_zotero_key(c) {
            return Err("Invalid Zotero collection key".into());
        }
    }

    let (api, user_id, settings) = connect(store)?;
    let local_keys = local_storage_key_set(&settings.local_dir);
    let remove_tags_lc: HashSet<String> = input
        .remove_tags
        .iter()
        .map(|t| t.trim().to_lowercase())
        .filter(|t| !t.is_empty())
        .collect();
    let add_tags_clean: Vec<String> = input
        .add_tags
        .iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();
    let rename = input.rename_tag.as_ref().and_then(|(from, to)| {
        let f = from.trim().to_lowercase();
        let t = to.trim().to_string();
        (!f.is_empty() && !t.is_empty()).then_some((f, t))
    });

    let done = zapi::change_all(&api, &keys, |item| {
        let data = &item["data"];
        let mut out = serde_json::Map::new();
        if input.add_collection.is_some() || input.remove_collection.is_some() {
            let (now, was) = (Vec::from_iter(input.add_collection.clone()), Vec::from_iter(input.remove_collection.clone()));
            out.extend(edited_collections(&data["collections"], &now, Some(&was)).map(|v| ("collections".to_string(), v)));
        }
        if !add_tags_clean.is_empty() || !remove_tags_lc.is_empty() || rename.is_some() {
            let old: Vec<String> = data["tags"].as_array().into_iter().flatten().filter_map(|t| t["tag"].as_str().map(String::from)).collect();
            let mut next: Vec<String> = Vec::new();
            let mut seen: HashSet<String> = HashSet::new();
            for tag in &old {
                let lc = tag.trim().to_lowercase();
                if remove_tags_lc.contains(&lc) {
                    continue;
                }
                let mapped = match &rename {
                    Some((from_lc, to)) if lc == *from_lc => to.clone(),
                    _ => tag.clone(),
                };
                if seen.insert(mapped.trim().to_lowercase()) {
                    next.push(mapped);
                }
            }
            next.extend(add_tags_clean.iter().filter(|t| seen.insert(t.to_lowercase())).cloned());
            out.extend(edited_tags(&data["tags"], &next, None).filter(|_| next != old).map(|v| ("tags".to_string(), v)));
        }
        (!out.is_empty()).then(|| out.into())
    });
    invalidate_api_cache();
    let done = done?;
    if let Some((_, e)) = done.refused.into_iter().next() {
        return Err(e.message());
    }
    let mut items: Vec<ZoteroItem> = done.items.iter().filter_map(|v| parse_zotero_item_fast(v, &local_keys)).collect();
    give_saved_files(store, &user_id, &settings.local_dir, &mut items);
    Ok(items)
}

/// Moves multiple Zotero items to Trash (`deleted: 1`) and removes them here.
pub fn batch_delete_items(
    library: &Library,
    store: &Store,
    item_keys: Vec<String>,
) -> Result<usize, String> {
    let keys: Vec<String> = item_keys
        .into_iter()
        .filter(|k| valid_zotero_key(k))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if keys.is_empty() {
        return Ok(0);
    }
    let (api, user_id, _) = connect(store)?;
    let done = trash(&api, &keys);
    invalidate_api_cache();
    let (gone, refused) = done?;
    // Only what is gone there goes here.
    prune_disk_index(store, &user_id, &gone);
    for k in &gone {
        let _ = library.remove(&format!("zotero-{}", k.to_ascii_lowercase()));
    }
    refused.map_or(Ok(gone.len()), Err)
}

/// Moves what belongs to `from` in Zotero to the item `to`: every note, and the PDFs that are marked (all of its
/// attachments when `to` has none). In the trash with their item they would be lost to the reader.
fn move_children(api: &Api, from: &str, to: &str) -> Result<(), String> {
    let children = |of: &str, kind: &str| -> Result<Vec<String>, PushError> {
        let all = match api.list(&format!("items/{of}/children?itemType={kind}")) {
            // Merged before, as far as it got.
            Err(PushError::Gone) if of == from => Vec::new(),
            all => all?.items,
        };
        let mine = all.iter().filter(|c| c["data"]["itemType"] == kind && !in_trash(c));
        Ok(mine.filter_map(|c| c["key"].as_str().filter(|k| valid_zotero_key(k)).map(String::from)).collect())
    };
    let bare = children(to, "attachment")?.is_empty();
    let mut moving = children(from, "note")?;
    for a in children(from, "attachment")? {
        if bare || !remote_marks(api, &a)?.items.is_empty() {
            moving.push(a);
        }
    }
    let done = zapi::change_all(api, &moving, |c| (c["data"]["parentItem"] != to).then(|| serde_json::json!({ "parentItem": to })))?;
    done.refused.into_iter().next().map_or(Ok(()), |(_, e)| Err(e.message()))
}

/// Safely merges duplicate Zotero items into `primary_key`:
/// 0) Moves the duplicates' notes and marked PDFs to `primary_key` in Zotero; nothing is trashed if that fails.
/// 1) Migrates all local cached doc, translations, summaries, roadmaps, glossaries, annotations,
///    and child notes from any duplicate (`zotero-<other>`) into `zotero-<primary_key>` FIRST so
///    translations and notes are NEVER wiped.
/// 2) Updates `primary_key` in Zotero with the unioned metadata/collections/tags (`patch`).
/// 3) Moves `trash_keys` to Zotero Trash and prunes them immediately from the local disk index.
///
/// Also returns the local papers that go on as the primary one.
pub fn merge_duplicates(
    library: &Library,
    store: &Store,
    primary_key: &str,
    trash_keys: Vec<String>,
    patch: UpdateItemInput,
) -> Result<(ZoteroItem, Vec<String>), String> {
    if !valid_zotero_key(primary_key) {
        return Err("Invalid Zotero item key".into());
    }
    let clean_trash: Vec<String> = trash_keys
        .into_iter()
        .filter(|k| valid_zotero_key(k) && !k.eq_ignore_ascii_case(primary_key))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let primary_doc_id = format!("zotero-{}", primary_key.to_ascii_lowercase());
    let (api, user_id, _) = connect(store)?;
    for tk in &clean_trash {
        move_children(&api, tk, primary_key)?;
    }
    let mut migrated_any = false;
    let mut moved = Vec::new();
    for tk in &clean_trash {
        let from_id = format!("zotero-{}", tk.to_ascii_lowercase());
        // Only what was handed over whole may be removed below.
        migrated_any |= library.migrate_paper_cache(&from_id, &primary_doc_id)?;
        if library.meta(&from_id).is_some() {
            moved.push(from_id);
        }
    }

    let updated = update_item(
        library,
        store,
        primary_key,
        UpdateItemInput {
            force: true,
            ..patch
        },
    )?;

    if !clean_trash.is_empty() {
        batch_delete_items(library, store, clean_trash.clone())?;
    }
    moved.iter().for_each(|id| library.goes_on_as(id, &primary_doc_id));

    // Ensure the migrated local paper's ZoteroLink points cleanly to `primary_key`.
    if migrated_any || library.doc(&primary_doc_id).is_ok() {
        let existing_link = library.zotero_link(&primary_doc_id);
        let zlink = ZoteroLink {
            user_id,
            item_key: updated.key.clone(),
            attachment_key: updated
                .attachment_key
                .clone()
                .or_else(|| existing_link.as_ref().map(|l| l.attachment_key.clone()))
                .unwrap_or_else(|| updated.key.clone()),
            collection_keys: updated.collections.clone(),
            last_synced_at: Some(annotations::now_unix()),
            ..Default::default()
        };
        let _ = library.set_zotero_link(&primary_doc_id, &zlink);
    }

    Ok((updated, moved))
}

/// Restores a trashed Zotero item (`deleted: 0`) back into the active library.
pub fn restore_item(store: &Store, item_key: &str) -> Result<(), String> {
    if !valid_zotero_key(item_key) {
        return Err("Invalid Zotero item key".into());
    }
    let (api, ..) = connect(store)?;
    zapi::change(&api, &format!("items/{item_key}"), |it| Ok(in_trash(it).then(|| serde_json::json!({ "deleted": 0 }))))?;
    invalidate_api_cache();
    Ok(())
}

/// Permanently deletes a trashed Zotero item (`DELETE /users/{uid}/items/{key}`).
pub fn delete_item_permanently(
    library: &Library,
    store: &Store,
    item_key: &str,
) -> Result<(), String> {
    if !valid_zotero_key(item_key) {
        return Err("Invalid Zotero item key".into());
    }
    let (api, ..) = connect(store)?;
    api.erase(&format!("items/{item_key}"))?;
    invalidate_api_cache();
    let doc_id = format!("zotero-{}", item_key.to_ascii_lowercase());
    let _ = library.remove(&doc_id);
    Ok(())
}

/// Permanently deletes all items currently in the Zotero Trash in batches of 50.
pub fn empty_trash(library: &Library, store: &Store) -> Result<usize, String> {
    let (api, ..) = connect(store)?;
    let mut removed = 0usize;
    let mut tries = 0;
    loop {
        let r = api.ask(api.get(&format!("items/trash?limit={BATCH}&format=keys")))?;
        let keys: Vec<String> = r.body.lines().map(str::trim).filter(|k| valid_zotero_key(k)).map(String::from).collect();
        if keys.is_empty() {
            break;
        }
        match api.delete(&format!("items?itemKey={}", keys.join(",")), r.version.unwrap_or(0)) {
            Ok(()) => tries = 0,
            // Something in the library changed since it was listed; the trash may have, too.
            Err(PushError::AlreadySent) if tries < 5 => {
                tries += 1;
                continue;
            }
            Err(e) => {
                invalidate_api_cache();
                return Err(e.message());
            }
        }
        for k in &keys {
            let _ = library.remove(&format!("zotero-{}", k.to_ascii_lowercase()));
        }
        removed += keys.len();
        if keys.len() < BATCH {
            break;
        }
    }
    invalidate_api_cache();
    Ok(removed)
}

/// Creates a new Zotero collection (root or nested under `parent_key`).
pub fn create_collection(
    store: &Store,
    name: &str,
    parent_key: Option<&str>,
    // The key it is to have, so that asking twice makes it once.
    own_key: Option<&str>,
) -> Result<Collection, String> {
    let clean_name = name.trim();
    if clean_name.is_empty() {
        return Err("Collection name cannot be empty".into());
    }
    let parent_val = match parent_key.map(str::trim).filter(|s| !s.is_empty()) {
        Some(pk) => {
            if !valid_zotero_key(pk) {
                return Err("Invalid parent collection key".into());
            }
            serde_json::Value::String(pk.to_string())
        }
        None => serde_json::Value::Bool(false),
    };
    let (api, ..) = connect(store)?;
    let key = own_key.filter(|k| valid_zotero_key(k)).map_or_else(new_zotero_key, String::from);
    let collection = serde_json::json!([{ "key": key, "version": 0, "name": clean_name, "parentCollection": parent_val }]);
    let v = api.ask(api.post("collections", &collection))?.json()?;
    // 412: it is there, and only the answer to an earlier try got lost.
    let failed = &v["failed"]["0"];
    if !failed.is_null() && failed["code"] != 412 {
        return Err(zotero_error(failed["code"].as_u64().unwrap_or(400) as u16, failed["message"].as_str().unwrap_or_default()));
    }
    invalidate_api_cache();
    Ok(Collection {
        key,
        name: clean_name.to_string(),
        parent_collection: parent_key.map(str::trim).filter(|p| !p.is_empty()).map(String::from),
        num_items: 0,
    })
}

/// Renames an existing Zotero collection.
pub fn rename_collection(store: &Store, col_key: &str, name: &str) -> Result<Collection, String> {
    if !valid_zotero_key(col_key) {
        return Err("Invalid Zotero collection key".into());
    }
    let clean_name = name.trim();
    if clean_name.is_empty() {
        return Err("Collection name cannot be empty".into());
    }
    let (api, ..) = connect(store)?;
    let now = zapi::change(&api, &format!("collections/{col_key}"), |c| Ok((c["data"]["name"] != clean_name).then(|| serde_json::json!({ "name": clean_name }))))?;
    invalidate_api_cache();
    Ok(Collection {
        key: col_key.to_string(),
        name: clean_name.to_string(),
        parent_collection: now["data"]["parentCollection"].as_str().filter(|s| !s.is_empty()).map(String::from),
        num_items: now["meta"]["numItems"].as_u64().unwrap_or(0) as usize,
    })
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeleteCollectionResult {
    pub deleted_collections: Vec<String>,
    pub deleted_items: Vec<String>,
}

/// Collects `root_key` and all recursive sub-collections in bottom-up order (deepest children first,
/// `root_key` last).
fn collect_collection_subtree_bottom_up(cols: &[Collection], root_key: &str) -> Vec<String> {
    let mut by_parent: HashMap<&str, Vec<&str>> = HashMap::new();
    for c in cols {
        if let Some(ref p) = c.parent_collection {
            by_parent.entry(p.as_str()).or_default().push(c.key.as_str());
        }
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    fn visit<'a>(
        key: &'a str,
        by_parent: &HashMap<&'a str, Vec<&'a str>>,
        seen: &mut HashSet<&'a str>,
        out: &mut Vec<String>,
    ) {
        if !seen.insert(key) {
            return;
        }
        if let Some(children) = by_parent.get(key) {
            for child in children {
                visit(child, by_parent, seen, out);
            }
        }
        out.push(key.to_string());
    }
    visit(root_key, &by_parent, &mut seen, &mut out);
    out
}

/// Deletes a Zotero collection (and any nested sub-collections).
/// When `delete_items` is `false`, all papers inside the collection and its sub-collections remain
/// safe in "All papers". When `delete_items` is `true`, every top-level paper inside the
/// collection and all recursive sub-collections is moved to Zotero Trash and removed from the
/// local cache.
pub fn delete_collection(
    library: &Library,
    store: &Store,
    col_key: &str,
    delete_items: bool,
) -> Result<DeleteCollectionResult, String> {
    if !valid_zotero_key(col_key) {
        return Err("Invalid Zotero collection key".into());
    }
    let (api, user_id, _) = connect(store)?;

    // Discover all recursive sub-collections so we handle nested trees completely.
    let all_cols = list_collections(store)?;
    let subtree = collect_collection_subtree_bottom_up(&all_cols, col_key);

    let mut deleted_items: Vec<String> = Vec::new();
    if delete_items {
        // Gather every unique top-level item across this collection and all its sub-collections.
        let mut keys: HashSet<String> = HashSet::new();
        for ck in &subtree {
            let items = match api.list(&format!("collections/{ck}/items/top?itemType=-note")) {
                Err(PushError::Gone) => continue,
                items => items?.items,
            };
            // Only what the library shows: papers and PDFs without a parent.
            let shown = items.iter().filter(|it| it["data"]["itemType"] != "attachment" || standalone_pdf(&it["data"]).is_some());
            keys.extend(shown.filter_map(|it| it["key"].as_str().filter(|k| valid_zotero_key(k)).map(String::from)));
        }
        // To the trash, where they can be restored from.
        let done = trash(&api, &Vec::from_iter(keys));
        invalidate_api_cache();
        let (gone, refused) = done?;
        prune_disk_index(store, &user_id, &gone);
        for k in gone {
            let doc_id = format!("zotero-{}", k.to_ascii_lowercase());
            let _ = library.remove(&doc_id);
            deleted_items.push(doc_id);
        }
        // The collection stays while papers that should have gone are left in it.
        if let Some(e) = refused {
            return Err(e);
        }
    }

    // Delete collections bottom-up so every sub-collection is removed cleanly.
    for ck in &subtree {
        let done = api.erase(&format!("collections/{ck}"));
        invalidate_api_cache();
        done?;
    }
    Ok(DeleteCollectionResult {
        deleted_collections: subtree,
        deleted_items,
    })
}

/// Imports a paper from Zotero into OpenPaper's library, saves its PDF coordinate map and Zotero
/// link, and pulls all existing Zotero annotations for the attachment.
pub fn import_item(
    library: &Library,
    store: &Store,
    item_key: &str,
    attachment_key: Option<&str>,
    title_hint: Option<&str>,
    arxiv_hint: Option<&str>,
    doi_hint: Option<&str>,
    url_hint: Option<&str>,
) -> Result<ImportResult, String> {
    import_item_with_progress(
        library,
        store,
        item_key,
        attachment_key,
        title_hint,
        arxiv_hint,
        doi_hint,
        url_hint,
        |_| {},
    )
}

/// The source of a paper whose PDF is here to read but whose text hasn't been read yet.
pub const UNREAD: &str = "zotero/unread.pdf";

/// Whether only the PDF of a paper is here so far (see [`open_pdf_first`] and `arxiv::open_pdf_first`).
pub fn is_unread(doc: &model::Doc) -> bool {
    doc.source == UNREAD && doc.blocks.is_empty()
}

/// Opens a Zotero paper for reading at once: finds its PDF and nothing more, so the pages show while
/// [`read_text`] works out sentences, figures and references and the sync brings the annotations.
/// `None` when that isn't possible (no PDF attached, or the paper is here already); then the paper is
/// imported as a whole.
pub fn open_pdf_first(
    library: &Library,
    store: &Store,
    item_key: &str,
    attachment_key: Option<&str>,
    title_hint: Option<&str>,
) -> Option<ImportResult> {
    let attachment_key = attachment_key.filter(|k| valid_zotero_key(k) && valid_zotero_key(item_key))?;
    let doc_id = format!("zotero-{}", item_key.to_ascii_lowercase());
    if library.doc_stamp(&doc_id).is_ok() {
        return None;
    }
    let title = title_hint.map(str::trim).filter(|t| !t.is_empty())?;
    let (user_id, key, settings) = require_auth(store).ok()?;
    let (bytes, local) = load_attachment_pdf(&user_id, &key, &settings, store.webdav_password().as_deref(), attachment_key).ok()?;
    if !looks_like_pdf_bytes(&bytes) {
        return None;
    }
    if !local {
        library.save_pdf(&doc_id, &bytes).ok()?;
    }
    let doc = model::Doc {
        id: doc_id,
        title: title.to_string(),
        source: UNREAD.to_string(),
        blocks: Vec::new(),
        math: Vec::new(),
        anchors: HashMap::new(),
        reader: 0,
        pictures: false,
    };
    let meta = library.save(&doc).ok()?;
    let link = ZoteroLink {
        user_id,
        item_key: item_key.to_string(),
        attachment_key: attachment_key.to_string(),
        collection_keys: Vec::new(),
        library_version: None,
        last_synced_at: None,
        synced: None,
    };
    library.set_zotero_link(&doc.id, &link).ok()?;
    Some(ImportResult { meta, link, annotations_pulled: 0, used_local_pdf: local })
}

/// Reads the text of a paper opened with [`open_pdf_first`]. Marks made on its pages meanwhile stay.
pub fn read_text(
    library: &Library,
    store: &Store,
    doc_id: &str,
    arxiv_hint: Option<&str>,
    doi_hint: Option<&str>,
    url_hint: Option<&str>,
) -> Result<model::Doc, String> {
    // Asked for from two windows, it is read once.
    let lock = text_lock(doc_id);
    let _reading = lock.lock().unwrap_or_else(|e| e.into_inner());
    let unread = library.doc(doc_id)?;
    if !is_unread(&unread) {
        return Ok(unread.as_ref().clone());
    }
    let Some(link) = library.zotero_link(doc_id) else {
        // Opened from arXiv, not from Zotero.
        let id = doc_id.strip_prefix("arxiv-").ok_or_else(|| "This paper is not linked to a Zotero item".to_string())?;
        let pdf = library.pdf_cache_path(doc_id).and_then(|p| std::fs::read(p).map_err(|e| e.to_string())).ok();
        let doc = arxiv::fetch_with(&id.replace('_', "/"), pdf.as_deref())?;
        library.doc_stamp(doc_id)?;
        return crate::storage::replace_text(library, doc_id, &unread, doc);
    };
    let html = arxiv_hint
        .and_then(arxiv::parse_id)
        .or_else(|| doi_hint.and_then(arxiv::find_id_in_text))
        .or_else(|| url_hint.and_then(arxiv::parse_id))
        .and_then(|id| arxiv::fetch_html_only(&id));
    let title = Some(unread.title.as_str());
    let name = format!("{}.pdf", link.attachment_key);
    let (doc, map) = resolve_pdf_bytes_for_doc(library, store, doc_id)
        .and_then(|bytes| read_attachment(&bytes, html, doc_id, title, &name))
        .or_else(|e| {
            // A scan, for example: the web may have the paper with its text.
            fallback_import(&link.item_key, title, arxiv_hint, doi_hint, url_hint, &[]).map(|d| (d, None)).map_err(|_| e)
        })?;
    // Removed from the library meanwhile: it must not come back.
    library.doc_stamp(doc_id)?;
    // A sync may have moved the paper to another PDF of its item, with a map of its own.
    let same_pdf = library.zotero_link(doc_id).is_some_and(|l| l.attachment_key == link.attachment_key);
    if let Some(map) = map.as_ref().filter(|_| same_pdf) {
        library.set_pdf_map(doc_id, map)?;
    }
    crate::storage::replace_text(library, doc_id, &unread, doc)
}

fn text_lock(doc_id: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    LOCKS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(doc_id.to_string())
        .or_default()
        .clone()
}

/// The text of a Zotero PDF. Prefers arXiv's LaTeXML HTML when available (clean figures, tables,
/// KaTeX equations, and unbroken paragraphs; `html` if it is here already) while still building
/// `PdfMap` from the PDF itself for exact highlight/note coordinate sync.
fn read_attachment(
    bytes: &[u8],
    html: Option<model::Doc>,
    doc_id: &str,
    title_hint: Option<&str>,
    name: &str,
) -> Result<(model::Doc, Option<pdfmap::PdfMap>), String> {
    let title_hint = title_hint.map(str::trim).filter(|t| !t.is_empty());
    if let Some(mut doc) = html.or_else(|| arxiv::fetch_for_first_page(&crate::pdfkit::first_page_text(bytes)?)) {
        arxiv::repair_missing_figures_from_pdf(&mut doc, bytes);
        if let Some(t) = title_hint.filter(|_| doc.title.is_empty()) {
            doc.title = t.to_string();
        }
        doc.id = doc_id.to_string();
        return Ok((doc, pdfmap::from_pdf_bytes(bytes)));
    }
    let (mut builder, map) = pdf::parse_with_map(bytes)?;
    if builder.title.is_empty() {
        builder.title = title_hint.unwrap_or(name).to_string();
    }
    Ok((builder.finish(doc_id.to_string(), &format!("zotero/{name}")), map))
}

/// Same as [`import_item`], reporting live stage names (`"downloading"`, `"parsing"`, `"annotations"`).
pub fn import_item_with_progress(
    library: &Library,
    store: &Store,
    item_key: &str,
    attachment_key: Option<&str>,
    title_hint: Option<&str>,
    arxiv_hint: Option<&str>,
    doi_hint: Option<&str>,
    url_hint: Option<&str>,
    mut on_stage: impl FnMut(&str),
) -> Result<ImportResult, String> {
    let _t0 = Instant::now();
    if !valid_zotero_key(item_key) {
        return Err("Invalid Zotero item key".into());
    }
    let (user_id, key, settings) = require_auth(store)?;
    let webdav_pass = store.webdav_password();
    let api = Api::new(authed_http()?, &api_base(), &user_id, &key);

    on_stage("downloading");
    // A paper read before stays with the PDF its annotations are on: an item can have several.
    let doc_id = format!("zotero-{}", item_key.to_ascii_lowercase());
    let linked = library.zotero_link(&doc_id).map(|l| l.attachment_key).filter(|k| k != item_key);
    let initial_att = linked
        .as_deref()
        .or(attachment_key)
        .filter(|k| valid_zotero_key(k))
        .map(|k| k.to_string());

    let meta_arxiv_id = arxiv_hint
        .and_then(arxiv::parse_id)
        .or_else(|| doi_hint.and_then(arxiv::find_id_in_text))
        .or_else(|| url_hint.and_then(arxiv::parse_id));

    // Fetch raw Zotero annotation JSON (when an attachment key is already known) and arXiv HTML
    // in parallel with PDF download & parsing so network round-trips overlap cleanly.
    let mut used_local_pdf = false;
    let mut pdf_map_opt = None;
    let mut active_att_key: Option<String> = initial_att.clone();
    let (doc_res, mut raw_ann_res) = std::thread::scope(|scope| {
        let ann_handle = initial_att.as_deref().and_then(|att_key| {
            if valid_zotero_key(att_key) {
                let api = &api;
                Some(scope.spawn(move || remote_marks(api, att_key)))
            } else {
                None
            }
        });

        let mut html_handle = meta_arxiv_id
            .as_deref()
            .map(|aid| scope.spawn(move || arxiv::fetch_html_only(aid)));
        let mut html_result: Option<Option<model::Doc>> = None;
        let mut take_html = || -> Option<model::Doc> {
            if let Some(h) = html_handle.take() {
                html_result = Some(h.join().ok().flatten());
            }
            html_result.as_mut().and_then(Option::take)
        };

        let mut try_parse_pdf = |bytes: &[u8],
                                 is_local: bool,
                                 att_name: &str,
                                 used_local: &mut bool,
                                 map_out: &mut Option<crate::pdfmap::PdfMap>|
         -> Result<model::Doc, String> {
            #[cfg(debug_assertions)]
            eprintln!(
                "[zotero_import] loaded PDF ({} KB, local={is_local}) in {} ms",
                bytes.len() / 1024,
                _t0.elapsed().as_millis()
            );
            *used_local = is_local;
            on_stage("parsing");

            let (doc, map) = read_attachment(bytes, take_html(), &doc_id, title_hint, att_name)?;
            #[cfg(debug_assertions)]
            eprintln!(
                "[zotero_import] read the text ({} blocks) in {} ms",
                doc.blocks.len(),
                _t0.elapsed().as_millis()
            );
            *map_out = map;
            Ok(doc)
        };

        let mut last_err: Option<String> = None;
        let mut doc_ok: Option<model::Doc> = None;
        let mut extra_urls: Vec<String> = Vec::new();

        // 1. Fast path: try the attachment key reported by `links.attachment` with zero extra API calls.
        if let Some(ref att_key) = initial_att {
            let att_name = format!("{att_key}.pdf");
            match load_attachment_pdf(
                &user_id,
                &key,
                &settings,
                webdav_pass.as_deref(),
                att_key,
            ) {
                Ok((bytes, is_local)) => {
                    match try_parse_pdf(&bytes, is_local, &att_name, &mut used_local_pdf, &mut pdf_map_opt) {
                        Ok(doc) => {
                            active_att_key = Some(att_key.clone());
                            doc_ok = Some(doc);
                        }
                        Err(e) => last_err = Some(e),
                    }
                }
                Err(e) => last_err = Some(e),
            }
        }

        // 2. If the fast path had no attachment key or failed, inspect ALL child PDF attachments
        //    (handles items whose `links.attachment` was an HTML snapshot, items with multiple PDF
        //    attachments, `linked_file` local PDFs, and `linked_url` PDFs).
        if doc_ok.is_none() {
            if let Ok(candidates) =
                find_pdf_attachments(&api, item_key, &settings.local_dir, None).map(|found| found.unwrap_or_default().0)
            {
                for cand in candidates {
                    if let Some(ref u) = cand.url {
                        if !extra_urls.contains(u) {
                            extra_urls.push(u.clone());
                        }
                    }
                    // If `initial_att` matched this candidate and it's a `linked_file`, we haven't
                    // tried its `local_path` yet; otherwise skip re-downloading the exact same key.
                    let already_tried_stored = initial_att.as_deref() == Some(cand.key.as_str());
                    let loaded: Option<Result<(Vec<u8>, bool), String>> =
                        if cand.link_mode == "linked_file" {
                            if let Some(path) = cand
                                .local_path
                                .as_deref()
                                .and_then(|p| resolve_linked_pdf_path(p, &settings.local_dir))
                            {
                                match std::fs::read(&path) {
                                    Ok(b) if !b.is_empty() => Some(Ok((b, true))),
                                    _ => None,
                                }
                            } else if !already_tried_stored {
                                Some(load_attachment_pdf(
                                    &user_id,
                                    &key,
                                    &settings,
                                    webdav_pass.as_deref(),
                                    &cand.key,
                                ))
                            } else {
                                None
                            }
                        } else if cand.link_mode == "linked_url" {
                            // `linked_url` has no stored file on WebDAV/Cloud; its URL was added
                            // to `extra_urls` for `fallback_import` below.
                            None
                        } else if !already_tried_stored {
                            Some(load_attachment_pdf(
                                &user_id,
                                &key,
                                &settings,
                                webdav_pass.as_deref(),
                                &cand.key,
                            ))
                        } else {
                            None
                        };

                    if let Some(res) = loaded {
                        match res {
                            Ok((bytes, is_local)) => {
                                match try_parse_pdf(
                                    &bytes,
                                    is_local,
                                    &cand.name,
                                    &mut used_local_pdf,
                                    &mut pdf_map_opt,
                                ) {
                                    Ok(doc) => {
                                        active_att_key = Some(cand.key.clone());
                                        doc_ok = Some(doc);
                                        break;
                                    }
                                    Err(e) => last_err = Some(e),
                                }
                            }
                            Err(e) => {
                                if last_err.is_none() {
                                    last_err = Some(e);
                                }
                            }
                        }
                    }
                }
            }
        }

        // 3. Fallback: arXiv HTML or open-access fetch across arXiv ID, linked attachment URLs,
        //    item URL, DOI, and exact title match on arXiv.
        let doc_res = if let Some(doc) = doc_ok {
            Ok(doc)
        } else {
            on_stage("parsing");
            if let Some(mut doc) = take_html() {
                if let Some(t) = title_hint.map(str::trim).filter(|t| !t.is_empty()) {
                    if doc.title.is_empty() {
                        doc.title = t.to_string();
                    }
                }
                doc.id = format!("zotero-{}", item_key.to_ascii_lowercase());
                Ok(doc)
            } else {
                fallback_import(
                    item_key,
                    title_hint,
                    arxiv_hint,
                    doi_hint,
                    url_hint,
                    &extra_urls,
                )
                .map_err(|_| {
                    last_err.unwrap_or_else(|| {
                        "This Zotero item has no stored PDF, arXiv ID, or open-access link"
                            .to_string()
                    })
                })
            }
        };

        let raw_ann = ann_handle.and_then(|h| h.join().ok());
        (doc_res, raw_ann)
    });

    let doc = doc_res?;
    let meta = crate::storage::save_read(library, &doc)?;
    if let Some(ref map) = pdf_map_opt {
        let _ = library.set_pdf_map(&doc.id, map);
    }

    // If we resolved a different attachment key via `/children`, pull its annotations now.
    if active_att_key != initial_att {
        if let Some(ref ak) = active_att_key {
            if valid_zotero_key(ak) {
                raw_ann_res = Some(remote_marks(&api, ak));
            }
        }
    }

    let att_key_str = active_att_key.unwrap_or_else(|| item_key.to_string());
    let mut zlink = ZoteroLink {
        user_id: user_id.clone(),
        item_key: item_key.to_string(),
        attachment_key: att_key_str.clone(),
        collection_keys: Vec::new(),
        library_version: None,
        last_synced_at: None,
        synced: None,
    };

    // Map the already-fetched Zotero annotations against the PDF coordinate map.
    let mut annotations_pulled = 0usize;
    if let Some(Ok(listed)) = raw_ann_res {
        on_stage("annotations");
        let remote: Vec<Annotation> = listed.items
            .iter()
            .filter_map(|item| annotations::from_zotero_item(item, pdf_map_opt.as_ref()))
            .collect();
        annotations_pulled = library
            .update_annotations(&doc.id, |all| {
                // Those on the item's other PDFs weren't asked for here; the next sync does.
                let elsewhere = |a: &Annotation| a.zotero_key.is_some() && a.parent_attachment.as_ref().is_some_and(|p| *p != att_key_str);
                let (others, mine): (Vec<_>, Vec<_>) = std::mem::take(all).into_iter().partition(elsewhere);
                let (merged, pulled, _) = annotations::merge_remote(mine, remote);
                *all = merged;
                all.extend(others);
                annotations::sort(all);
                pulled
            })
            .unwrap_or_default();
        zlink.library_version = listed.version;
        zlink.last_synced_at = Some(annotations::now_unix());
    }
    library.set_zotero_link(&doc.id, &zlink)?;

    #[cfg(debug_assertions)]
    eprintln!(
        "[zotero_import] done item={item_key} annotations={annotations_pulled} total={} ms",
        _t0.elapsed().as_millis()
    );

    Ok(ImportResult {
        meta,
        link: zlink,
        annotations_pulled,
        used_local_pdf,
    })
}

fn fallback_import(
    item_key: &str,
    title_hint: Option<&str>,
    arxiv_hint: Option<&str>,
    doi_hint: Option<&str>,
    url_hint: Option<&str>,
    extra_urls: &[String],
) -> Result<model::Doc, String> {
    let mut targets: Vec<String> = Vec::new();
    let mut push_unique = |s: &str| {
        let t = s.trim();
        if !t.is_empty() && !targets.iter().any(|x| x == t) {
            targets.push(t.to_string());
        }
    };

    if let Some(a) = arxiv_hint {
        push_unique(a);
    }
    for u in extra_urls {
        push_unique(u);
    }
    // Prefer direct arXiv/PDF URLs ahead of a publisher DOI landing page that may block bots.
    if let Some(u) = url_hint {
        let low = u.to_ascii_lowercase();
        if low.contains("arxiv.org") || low.contains(".pdf") || low.contains("openreview.net") {
            push_unique(u);
        }
    }
    if let Some(d) = doi_hint {
        push_unique(d);
    }
    if let Some(u) = url_hint {
        push_unique(u);
    }

    let mut last_err = "No source URL or DOI".to_string();
    for target in &targets {
        match link::fetch(target) {
            Ok(mut doc) => {
                if let Some(t) = title_hint.map(str::trim).filter(|t| !t.is_empty()) {
                    if doc.title.is_empty() {
                        doc.title = t.to_string();
                    }
                }
                doc.id = format!("zotero-{}", item_key.to_ascii_lowercase());
                return Ok(doc);
            }
            Err(e) => last_err = e,
        }
    }

    // Last resort: check if an exact-title arXiv preprint exists for this paper.
    if let Some(title) = title_hint.map(str::trim).filter(|t| t.len() >= 12) {
        if let Some(aid) = link::arxiv_twin(title) {
            if let Ok(mut doc) = arxiv::fetch(&aid) {
                if doc.title.is_empty() {
                    doc.title = title.to_string();
                }
                doc.id = format!("zotero-{}", item_key.to_ascii_lowercase());
                return Ok(doc);
            }
        }
    }

    Err(last_err)
}

// ---- Annotation sync ------------------------------------------------------------------------

/// Where annotation requests go: Zotero, or a stand-in server in tests.
fn api_base() -> String {
    #[cfg(test)]
    if let Some(base) = tests::API_BASE.with(|b| b.borrow().clone()) {
        return base;
    }
    ZOTERO_API_BASE.to_string()
}

/// All annotations on a PDF, as Zotero has them.
fn remote_marks(api: &Api, attachment_key: &str) -> Result<zapi::Listing, PushError> {
    let mut listed = api.list(&format!("items/{attachment_key}/children?itemType=annotation"))?;
    listed.items.retain(|it| !in_trash(it));
    Ok(listed)
}

/// Fetches the official Zotero Web API v3 BibTeX export for one Zotero item.
pub fn fetch_item_bibtex(store: &Store, item_key: &str) -> Option<String> {
    if !valid_zotero_key(item_key) {
        return None;
    }
    let (api, ..) = connect(store).ok()?;
    let text = api.ask(api.get(&format!("items/{item_key}?format=bibtex")).timeout(Duration::from_secs(10))).ok()?.body;
    let trimmed = text.trim();
    (trimmed.starts_with('@') && trimmed.contains('{')).then(|| trimmed.to_string())
}

/// One sync at a time per paper: two at once would both upload the same new annotation.
fn sync_lock(doc_id: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    LOCKS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(doc_id.to_string())
        .or_default()
        .clone()
}

/// The paper's PDF word map, built from its PDF when it was imported from another source.
pub fn pdf_map_for_doc(library: &Library, store: &Store, doc_id: &str) -> Option<Arc<pdfmap::PdfMap>> {
    if let Some(map) = library.pdf_map(doc_id) {
        return Some(map);
    }
    let map = Arc::new(pdfmap::from_pdf_bytes(&resolve_pdf_bytes_for_doc(library, store, doc_id).ok()?)?);
    let _ = library.set_pdf_map(doc_id, &map);
    Some(map)
}

/// Records the outcome of an upload on the annotation as it is now, which may have been edited or
/// deleted while the request was on its way (`sent` is what Zotero got).
fn after_push(all: &mut Vec<Annotation>, sent: &Annotation, zotero_key: &str, version: u64, attachment_key: &str) {
    let mut done = sent.clone();
    done.local_id = Some(sent.id.clone()).filter(|id| id != zotero_key).or(done.local_id);
    done.id = zotero_key.to_string();
    done.zotero_key = Some(zotero_key.to_string());
    done.zotero_version = Some(version);
    done.parent_attachment = Some(attachment_key.to_string());
    done.moved = false;
    done.base = None;
    done.problem = None;
    match all.iter_mut().find(|a| a.is(&sent.id)) {
        Some(now) => {
            let deleted = now.sync_state == SyncState::PendingDelete;
            // Dragged somewhere else meanwhile.
            if now.moved && now.position != sent.position {
                done.moved = true;
                done.position = now.position.clone();
                done.page_label = now.page_label.clone();
                done.sort_index = now.sort_index.clone();
                done.context_hint = now.context_hint.clone();
            }
            done.sync_state = if deleted {
                SyncState::PendingDelete
            } else if now.same_content(sent) && !done.moved {
                SyncState::Synced
            } else {
                SyncState::PendingUpdate
            };
            done.annotation_type = now.annotation_type;
            done.color = now.color.clone();
            done.text = now.text.clone();
            done.comment = now.comment.clone();
            done.tags = now.tags.clone();
            done.date_modified = now.date_modified.clone();
            done.base = (done.sync_state != SyncState::Synced).then(|| annotations::Content::of(sent));
            *now = done;
        }
        // Deleted here before it had a Zotero key: the copy just made there has to go too.
        None => {
            done.sync_state = SyncState::PendingDelete;
            all.push(done);
        }
    }
}

/// The PDF of an item that its annotations belong on, when that isn't the linked one: an item can
/// have several (merging duplicates keeps each one's), and the link can name something that is no
/// PDF of the item. A linked PDF that anything is marked on stays.
fn better_attachment(
    api: &Api,
    pdfs: &[PdfAttachmentCandidate],
    linked: &str,
    local: &[Annotation],
) -> Option<PdfAttachmentCandidate> {
    let listed = pdfs.iter().any(|p| p.key == linked);
    let waiting = local.iter().any(|a| a.sync_state != SyncState::Synced);
    if listed && (pdfs.len() < 2 || waiting || local.iter().any(|a| a.parent_attachment.as_deref() == Some(linked))) {
        return None;
    }
    if waiting {
        // Made on the PDF that is shown for want of the linked one: the first.
        return pdfs.first().cloned();
    }
    let mut best: Option<(usize, &PdfAttachmentCandidate)> = None;
    for pdf in pdfs {
        let n = remote_marks(api, &pdf.key).ok()?.items.len();
        if listed && n > 0 && pdf.key == linked {
            return None;
        }
        if best.is_none_or(|(most, _)| n > most) {
            best = Some((n, pdf));
        }
    }
    best.filter(|(n, _)| *n > 0 || !listed).map(|(_, pdf)| pdf.clone())
}

/// Reads and marks the paper in another PDF of its item from now on. Returns whether that one is
/// laid out differently from the one shown so far, or `None` when it can't be had: nothing changed.
fn switch_attachment(
    library: &Library,
    store: &Store,
    user_id: &str,
    key: &str,
    doc_id: &str,
    link: &mut ZoteroLink,
    to: &PdfAttachmentCandidate,
) -> Option<bool> {
    let old = library.pdf_map(doc_id);
    let settings = store.settings();
    let on_disk = to.local_path.as_deref().filter(|_| to.link_mode == "linked_file").and_then(|p| resolve_linked_pdf_path(p, &settings.local_dir));
    let (bytes, local) = match on_disk {
        Some(path) => (std::fs::read(path).ok()?, true),
        None => load_attachment_pdf(user_id, key, &settings, store.webdav_password().as_deref(), &to.key).ok()?,
    };
    let map = pdfmap::from_pdf_bytes(&bytes)?;
    let same = old.as_ref().is_some_and(|old| old.same_layout(&map));
    if !same {
        let copy = library.pdf_cache_path(doc_id).ok()?;
        if local {
            let _ = std::fs::remove_file(&copy);
        } else {
            library.save_pdf(doc_id, &bytes).ok()?;
        }
        library.set_pdf_map(doc_id, &map).ok()?;
        if let Some(old) = &old {
            // Marks that aren't in Zotero yet go along to the same words.
            let doc = library.doc(doc_id).ok();
            library
                .update_annotations(doc_id, |all| {
                    for a in all.iter_mut().filter(|a| a.zotero_key.is_none()) {
                        let source = annotations::source_sentence(doc.as_deref(), a);
                        annotations::relocate(a, old, &map, source.as_deref());
                        annotations::place_on(a, &map);
                    }
                })
                .ok()?;
        }
    }
    link.attachment_key = to.key.clone();
    library.set_zotero_link(doc_id, link).ok()?;
    Some(!same)
}

/// What came of sending the annotations of a paper.
#[derive(Default)]
struct Sent {
    pushed: usize,
    deleted: usize,
    unplaced: usize,
    failed: usize,
    restored: usize,
    error: Option<String>,
    /// Ids of new ones that Zotero has already, from an earlier upload whose reply got lost.
    there_already: Vec<String>,
    /// Zotero's keys of what was written, and the newest version that made.
    written: HashSet<String>,
    version: u64,
}

/// Why an annotation can't be sent, shown to the reader.
const NOT_IN_PDF: &str = "Its text couldn't be found in the PDF";

/// A paper whose annotations are being sent.
struct Marks<'a> {
    library: &'a Library,
    api: &'a Api,
    doc_id: &'a str,
    /// The PDF that new ones belong to.
    attachment: &'a str,
    map: Option<&'a pdfmap::PdfMap>,
    sent: Sent,
}

impl Marks<'_> {
    fn in_state(&self, state: fn(&Annotation) -> bool) -> Vec<Annotation> {
        self.library.annotations(self.doc_id).into_iter().filter(state).collect()
    }

    /// Notes why one can't be sent. It stays here as it is.
    fn refused(&mut self, id: &str, why: String) -> Result<(), String> {
        self.sent.failed += 1;
        self.library.update_annotations(self.doc_id, |all| {
            if let Some(a) = all.iter_mut().find(|a| a.is(id)) {
                a.problem = Some(why.clone());
            }
        })?;
        self.sent.error.get_or_insert(why);
        Ok(())
    }

    /// What Zotero has of these by now, by key.
    fn there(&self, keys: &[String]) -> Result<HashMap<String, Annotation>, PushError> {
        let found = self.api.items(keys)?;
        Ok(found.iter().filter_map(|it| annotations::from_zotero_item(it, self.map)).filter_map(|a| Some((a.zotero_key.clone()?, a))).collect())
    }

    /// Deletes what was deleted here. One that was worked on in Zotero since is not what was thrown away: it comes back.
    fn delete(&mut self) -> Result<(), String> {
        let gone: Vec<Annotation> = self.in_state(|a| a.sync_state == SyncState::PendingDelete);
        let forget = |sent: &mut Sent, ids: &[String]| {
            sent.deleted += ids.len();
            self.library.update_annotations(self.doc_id, |all| all.retain(|a| a.sync_state != SyncState::PendingDelete || !ids.contains(&a.id)))
        };
        // Without a key it may still be there: its upload went out, and the reply got lost.
        let key = |a: &Annotation| a.zotero_key.clone().unwrap_or_else(|| annotations::upload_key(&a.id));
        if let [one] = &gone[..] {
            match self.api.delete(&format!("items/{}", key(one)), one.zotero_version.unwrap_or(0)) {
                Ok(()) | Err(PushError::Gone) => return forget(&mut self.sent, &[one.id.clone()]),
                Err(PushError::AlreadySent) => {}
                Err(PushError::Refused(why)) => return self.refused(&one.id, why),
                Err(e) => return Err(e.message()),
            }
        }
        for some in gone.chunks(BATCH) {
            let mut left: Vec<&Annotation> = some.iter().collect();
            for round in 0..5 {
                let keys: Vec<String> = left.iter().map(|a| key(a)).collect();
                let listed = self.api.ask(self.api.get(&format!("items?limit={BATCH}&itemKey={}", keys.join(","))))?;
                let there: HashMap<String, Annotation> = (listed.json()?.as_array().into_iter().flatten())
                    .filter(|it| !in_trash(it))
                    .filter_map(|it| annotations::from_zotero_item(it, self.map))
                    .filter_map(|a| Some((a.zotero_key.clone()?, a)))
                    .collect();
                let (mut back, mut go): (Vec<Annotation>, Vec<&Annotation>) = (Vec::new(), Vec::new());
                for a in left {
                    match there.get(&key(a)) {
                        Some(now) if a.base.as_ref().is_some_and(|b| !b.still(now)) => back.push(now.clone()),
                        _ => go.push(a),
                    }
                }
                if !back.is_empty() {
                    self.sent.restored += back.len();
                    self.library.update_annotations(self.doc_id, |all| {
                        for now in back {
                            if let Some(a) = all.iter_mut().find(|a| a.zotero_key == now.zotero_key) {
                                *a = Annotation { id: a.id.clone(), local_id: a.local_id.clone(), anchor: a.anchor.clone(), ..now };
                            }
                        }
                    })?;
                }
                left = go;
                let keys: Vec<String> = left.iter().map(|a| key(a)).filter(|k| there.contains_key(k)).collect();
                let done = if keys.is_empty() { Ok(()) } else { self.api.delete(&format!("items?itemKey={}", keys.join(",")), listed.version.unwrap_or(0)) };
                match done {
                    Ok(()) | Err(PushError::Gone) => {
                        forget(&mut self.sent, &left.iter().map(|a| a.id.clone()).collect::<Vec<_>>())?;
                        break;
                    }
                    // Something in the library changed since they were read.
                    Err(PushError::AlreadySent) if round < 4 => {}
                    Err(PushError::Refused(why)) => {
                        for a in &left {
                            self.refused(&a.id, why.clone())?;
                        }
                        break;
                    }
                    Err(e) => return Err(e.message()),
                }
            }
        }
        Ok(())
    }

    /// Sends what was changed here, and only that. What was changed there too is put together first.
    fn update(&mut self) -> Result<(), String> {
        let mut todo = self.in_state(|a| a.sync_state == SyncState::PendingUpdate && a.zotero_key.is_some());
        for round in 0..5 {
            let mut again: Vec<String> = Vec::new();
            for some in todo.chunks(BATCH) {
                let (mut asked, mut items) = (Vec::new(), Vec::new());
                for a in some {
                    let mut patch = annotations::to_zotero_patch_payload(a);
                    if patch.is_empty() {
                        // Changed, and changed back.
                        self.library.update_annotations(self.doc_id, |all| {
                            if let Some(now) = all.iter_mut().find(|x| *x == a) {
                                now.sync_state = SyncState::Synced;
                                now.base = None;
                            }
                        })?;
                        continue;
                    }
                    patch.insert("key".into(), a.zotero_key.as_deref().unwrap_or_default().into());
                    patch.insert("version".into(), a.zotero_version.unwrap_or(0).into());
                    asked.push(a);
                    items.push(patch.into());
                }
                let mut differs = Vec::new();
                let mut refused = Vec::new();
                let done = self.api.update(&items)?;
                self.library.update_annotations(self.doc_id, |all| {
                    for (a, done) in asked.into_iter().zip(done) {
                        let key = a.zotero_key.clone().unwrap_or_default();
                        match done {
                            Ok(version) => {
                                after_push(all, a, &key, version, a.parent_attachment.as_deref().unwrap_or(self.attachment));
                                self.sent.pushed += 1;
                                self.sent.version = self.sent.version.max(version);
                                self.sent.written.insert(key);
                            }
                            Err(PushError::Refused(why)) => refused.push((a.id.clone(), why)),
                            Err(_) => differs.push(key),
                        }
                    }
                })?;
                for (id, why) in refused {
                    self.refused(&id, why)?;
                }
                if differs.is_empty() {
                    continue;
                }
                let there = self.there(&differs)?;
                self.library.update_annotations(self.doc_id, |all| {
                    for a in all.iter_mut().filter(|a| a.sync_state == SyncState::PendingUpdate) {
                        let Some(key) = a.zotero_key.clone().filter(|k| differs.contains(k)) else { continue };
                        match there.get(&key) {
                            Some(now) => annotations::rebase(a, now),
                            // Deleted in Zotero but edited here since: keep the edit, as a new annotation.
                            None => a.detach(),
                        }
                    }
                })?;
                again.extend(differs);
            }
            todo = self.in_state(|a| a.sync_state == SyncState::PendingUpdate && a.zotero_key.is_some());
            todo.retain(|a| a.zotero_key.as_ref().is_some_and(|k| again.contains(k)));
            if todo.is_empty() || round == 4 {
                break;
            }
        }
        Ok(())
    }

    fn create(&mut self, doc: Option<&model::Doc>) -> Result<(), String> {
        let mut new = self.in_state(|a| a.zotero_key.is_none() && matches!(a.sync_state, SyncState::PendingCreate | SyncState::Local | SyncState::PendingUpdate));
        let mut placed = Vec::new();
        for mut a in new.drain(..) {
            let source = annotations::source_sentence(doc, &a);
            if annotations::ensure_position(&mut a, self.map, source.as_deref()) {
                placed.push(a);
                continue;
            }
            self.sent.unplaced += 1;
            self.library.update_annotations(self.doc_id, |all| {
                if let Some(now) = all.iter_mut().find(|x| x.is(&a.id)) {
                    now.problem = Some(NOT_IN_PDF.into());
                }
            })?;
        }
        for some in placed.chunks(BATCH) {
            self.library.update_annotations(self.doc_id, |all| {
                for a in some {
                    if let Some(now) = all.iter_mut().find(|x| x.is(&a.id)) {
                        now.base.get_or_insert_with(|| annotations::Content::of(a));
                    }
                }
            })?;
            let items: Vec<serde_json::Value> = some
                .iter()
                .map(|a| {
                    let mut item = annotations::to_zotero_create_payload(a, self.attachment);
                    // The same annotation always asks for the same key: if a reply got lost after Zotero saved it, the
                    // retry is refused instead of making a second copy, and the pull pairs them up.
                    item["key"] = annotations::upload_key(&a.id).into();
                    item["version"] = 0.into();
                    item
                })
                .collect();
            let mut refused = Vec::new();
            let mut stopped = None;
            let done = self.api.write(&items)?;
            self.library.update_annotations(self.doc_id, |all| {
                for (a, done) in some.iter().zip(done) {
                    match done {
                        Ok((key, version)) => {
                            after_push(all, a, &key, version, self.attachment);
                            self.sent.pushed += 1;
                            self.sent.version = self.sent.version.max(version);
                            self.sent.written.insert(key);
                        }
                        Err(PushError::AlreadySent) => self.sent.there_already.push(a.id.clone()),
                        Err(e @ PushError::Stop(_)) => stopped = Some(e.message()),
                        Err(e) => refused.push((a.id.clone(), format!("Couldn't save annotation to Zotero: {}", e.message()))),
                    }
                }
            })?;
            for (id, why) in refused {
                self.refused(&id, why)?;
            }
            if let Some(e) = stopped {
                return Err(e);
            }
        }
        Ok(())
    }
}

/// Runs a full bidirectional annotation sync for one Zotero-linked paper:
/// 1. Pushes local deletes, creates, and updates to Zotero Web API v3, saving each as it succeeds.
/// 2. Pulls remote annotations from Zotero, from every PDF of the item, and merges them into
///    `<doc_id>.annotations.json`.
///
/// One annotation Zotero refuses doesn't hold up the others; it is reported in the summary. When nothing changed on
/// either side since the last time, one short answer from Zotero is all it takes.
pub fn sync_paper_annotations(
    library: &Library,
    store: &Store,
    doc_id: &str,
) -> Result<SyncSummary, String> {
    let lock = sync_lock(doc_id);
    let _running = lock.lock().unwrap_or_else(|e| e.into_inner());
    let (user_id, key, settings) = require_auth(store)?;
    let mut link = library
        .zotero_link(doc_id)
        .ok_or_else(|| "This paper is not linked to a Zotero item".to_string())?;
    if of_other_account(&link, &user_id) {
        return Err(OTHER_ACCOUNT.into());
    }
    if !valid_zotero_key(&link.attachment_key) {
        return Err("This Zotero paper has no PDF attachment to sync annotations with".into());
    }
    let api = Api::new(authed_http()?, &api_base(), &user_id, &key);
    let marks = library.annotations(doc_id);
    let settled = marks.iter().all(|a| a.sync_state == SyncState::Synced) && link.synced == Some(marks.len()) && (marks.is_empty() || !library.has_old_pdf_map(doc_id));
    let known = link.library_version.filter(|_| settled);
    let found = find_pdf_attachments(&api, &link.item_key, &settings.local_dir, known).map_err(|e| match e {
        PushError::Gone => {
            // What was made on it stays here, and doesn't ask again and again.
            let _ = library.update_annotations(doc_id, |all| all.iter_mut().filter(|a| a.waits()).for_each(|a| a.problem = Some(PAPER_GONE.into())));
            PAPER_GONE.to_string()
        }
        e => e.message(),
    })?;
    let Some((pdfs, pdfs_version)) = found else {
        let synced_at = annotations::now_unix();
        link.last_synced_at = Some(synced_at);
        library.set_zotero_link(doc_id, &link)?;
        return Ok(SyncSummary { annotations: marks, synced_at, ..Default::default() });
    };
    let pdfs: Vec<PdfAttachmentCandidate> = pdfs.into_iter().filter(|p| p.link_mode != "linked_url").collect();
    let pdf_changed = better_attachment(&api, &pdfs, &link.attachment_key, &marks)
        .and_then(|to| switch_attachment(library, store, &user_id, &key, doc_id, &mut link, &to))
        .unwrap_or(false);
    let att = link.attachment_key.clone();
    let elsewhere = |a: &Annotation| a.zotero_key.is_some() && a.parent_attachment.as_ref().is_some_and(|p| *p != att);
    // Only marks need the map, and building one may download the PDF.
    let unplaced_mark = marks.iter().any(|a| a.sync_state != SyncState::Synced && a.position.is_none());
    let pdf_map = if unplaced_mark || !marks.is_empty() && library.has_old_pdf_map(doc_id) {
        pdf_map_for_doc(library, store, doc_id)
    } else {
        library.pdf_map(doc_id)
    };
    // Read again: a new map moves the marks an older one misplaced.
    let mut snapshot = library.annotations(doc_id);
    let doc = library.doc(doc_id).ok();

    let snapshot_parents: Vec<String> = snapshot.iter().filter(|a| elsewhere(a)).filter_map(|a| a.parent_attachment.clone()).collect();

    // Marks an earlier version put at the top of page 1 because it couldn't find their text.
    if let Some(map) = &pdf_map {
        for ann in snapshot.iter_mut().filter(|a| !elsewhere(a)) {
            let source = annotations::source_sentence(doc.as_deref(), ann);
            if annotations::repair_position(ann, map, source.as_deref()) {
                let fixed = ann.clone();
                library.update_annotations(doc_id, |all| {
                    if let Some(a) = all.iter_mut().find(|a| a.id == fixed.id && a.sync_state != SyncState::PendingDelete) {
                        a.position = fixed.position;
                        a.page_label = fixed.page_label;
                        a.sort_index = fixed.sort_index;
                        a.context_hint = fixed.context_hint;
                        a.moved = true;
                        if a.sync_state == SyncState::Synced {
                            a.base = fixed.base;
                        }
                        a.sync_state = SyncState::PendingUpdate;
                    }
                })?;
            }
        }
    }

    // Everything is tried: what stood in the way of one the last time may be gone.
    library.update_annotations(doc_id, |all| all.iter_mut().for_each(|a| a.problem = None))?;
    let mut to_send = Marks { library, api: &api, doc_id, attachment: &att, map: pdf_map.as_deref(), sent: Sent::default() };
    to_send.delete()?;
    to_send.update()?;
    to_send.create(doc.as_deref())?;
    let sent = to_send.sent;

    // Pull remote annotations and merge them into the list as it is by now.
    let mut sources = vec![att.clone()];
    if pdfs.is_empty() {
        sources.extend(snapshot_parents);
    } else {
        sources.extend(pdfs.iter().map(|p| p.key.clone()));
    }
    // Still shown, since none of the item's PDFs could be had.
    let removed = !pdfs.is_empty() && pdfs.iter().all(|p| p.key != att);
    let mut asked = std::collections::HashSet::new();
    sources.retain(|k| valid_zotero_key(k) && asked.insert(k.clone()));
    let parsed = |items: &[serde_json::Value]| -> Vec<Annotation> {
        let of = |it: &serde_json::Value| {
            let own = it["data"]["parentItem"].as_str().is_none_or(|p| p == att);
            let mut a = annotations::from_zotero_item(it, pdf_map.as_deref().filter(|_| own))?;
            if let Some(map) = pdf_map.as_ref().filter(|_| !own) {
                annotations::place_on(&mut a, map);
            }
            Some(a)
        };
        items.iter().filter_map(of).collect()
    };
    // The oldest state that any of it was read in: what changed since is asked for the next time.
    let mut version = pdfs_version;
    let mut remote = Vec::new();
    for source in &sources {
        match remote_marks(&api, source) {
            Ok(listed) => {
                remote.append(&mut parsed(&listed.items));
                version = version.zip(listed.version).map(|(a, b)| a.min(b));
            }
            // What it had stays until another PDF takes its place.
            Err(PushError::Gone) if *source == att && removed => {
                let kept = |a: &Annotation| a.sync_state == SyncState::Synced && a.parent_attachment.as_ref().is_none_or(|p| *p == att);
                remote.extend(library.annotations(doc_id).into_iter().filter(kept));
            }
            Err(PushError::Gone) if *source != att => {}
            Err(e) => return Err(e.message()),
        }
    }
    // Zotero may answer from a copy that is a moment behind. What was just written is there, whatever the list says.
    let stale = version.is_some_and(|v| v < sent.version);
    // One that is not listed is looked for by itself before it counts as deleted.
    let missing: Vec<String> = {
        let listed: HashSet<&str> = remote.iter().filter_map(|a| a.zotero_key.as_deref()).collect();
        let known = library.annotations(doc_id);
        known.iter().filter(|a| a.sync_state == SyncState::Synced).filter_map(|a| a.zotero_key.clone()).filter(|k| !listed.contains(k.as_str()) && !sent.written.contains(k)).collect()
    };
    if !missing.is_empty() {
        let found = api.items(&missing)?;
        remote.extend(parsed(&found).into_iter().filter(|a| a.parent_attachment.as_ref().is_none_or(|p| sources.contains(p))));
    }
    let (mut annotations, pulled, remote_deleted) = library.update_annotations(doc_id, |all| {
        let (own, rest): (Vec<_>, Vec<_>) = std::mem::take(all).into_iter().partition(|a| {
            let Some(k) = a.zotero_key.as_ref().filter(|k| sent.written.contains(*k)) else { return false };
            remote.iter().find(|r| r.zotero_key.as_ref() == Some(k)).is_none_or(|r| stale && r.zotero_version < a.zotero_version)
        });
        remote.retain(|r| own.iter().all(|a| a.zotero_key != r.zotero_key));
        let (merged, pulled, gone) = annotations::merge_remote(rest, remote);
        *all = merged;
        all.extend(own);
        annotations::sort(all);
        // Its key is taken, but not by a copy of it on this paper: it gets another one next time.
        for a in all.iter_mut().filter(|a| a.zotero_key.is_none() && sent.there_already.contains(&a.id)) {
            a.local_id = Some(std::mem::replace(&mut a.id, annotations::new_local_id()));
        }
        (all.clone(), pulled, gone)
    })?;

    let synced_at = annotations::now_unix();
    link.library_version = version;
    link.synced = (!removed && annotations.iter().all(|a| a.sync_state == SyncState::Synced)).then_some(annotations.len());
    link.last_synced_at = Some(synced_at);
    library.set_zotero_link(doc_id, &link)?;
    let waiting = annotations.iter().filter(|a| a.waits()).count();
    annotations.retain(|a| a.sync_state != SyncState::PendingDelete);

    Ok(SyncSummary {
        annotations,
        pushed: sent.pushed,
        pulled,
        deleted: sent.deleted + remote_deleted,
        restored: sent.restored,
        unplaced: sent.unplaced,
        failed: sent.failed,
        waiting,
        error: sent.error,
        pdf_changed,
        synced_at,
    })
}

/// Papers of this account with annotations that wait to be sent.
fn papers_with_waiting_marks(library: &Library, user_id: &str) -> Vec<String> {
    let mut ids = library.annotated_ids();
    ids.retain(|id| {
        library.zotero_link(id).is_some_and(|l| valid_zotero_key(&l.attachment_key) && !of_other_account(&l, user_id))
            && library.annotations(id).iter().any(Annotation::waits)
    });
    ids
}

// ---- Rich Child Notes (Zotero Child Note HTML <-> Markdown) --------------------------------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PaperNote {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zotero_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zotero_version: Option<u64>,
    pub markdown: String,
    pub date_modified: String,
    #[serde(default)]
    pub sync_state: SyncState,
    /// What Zotero had, read back as Markdown, when the two were last the same.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    /// The key it is being added to Zotero with, saved before it is sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_key: Option<String>,
    /// Why it can't be sent. It is tried again when it or its paper is worked on, not by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

impl PaperNote {
    /// Something has to go to Zotero, and nothing is known to stand in its way.
    fn waits(&self) -> bool {
        self.sync_state != SyncState::Synced && self.problem.is_none()
    }

    /// The state of an edit that has not been sent.
    fn waiting(&self, linked: bool) -> SyncState {
        match (&self.zotero_key, linked) {
            (Some(_), _) => SyncState::PendingUpdate,
            (None, true) => SyncState::PendingCreate,
            (None, false) => SyncState::Local,
        }
    }

    /// Makes it a note that Zotero does not have.
    fn detach(&mut self) {
        self.zotero_key = None;
        self.zotero_version = None;
        self.base = None;
        self.new_key = None;
        self.problem = None;
        if self.sync_state != SyncState::PendingDelete {
            self.sync_state = SyncState::PendingCreate;
        }
    }
}

/// A key for a new item, as Zotero makes them.
fn new_zotero_key() -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    zotero_key_from(&format!("{now} {} {}", std::process::id(), annotations::new_local_id()))
}

/// The same key for the same seed.
pub fn zotero_key_from(seed: &str) -> String {
    const OF: &[u8] = b"23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
    let mut n = u128::from_str_radix(&md5_hex(seed.as_bytes()), 16).unwrap_or_default();
    (0..8)
        .map(|_| {
            let c = OF[(n % OF.len() as u128) as usize] as char;
            n /= OF.len() as u128;
            c
        })
        .collect()
}

fn notes_path(library: &Library, doc_id: &str) -> PathBuf {
    library.root().join(format!("{doc_id}.notes.json"))
}

/// The notes as they are saved, with those that still have to be deleted in Zotero. A file that can't be read is put
/// aside rather than written over.
fn read_notes(library: &Library, doc_id: &str) -> Vec<PaperNote> {
    crate::library::read_or_put_aside(&notes_path(library, doc_id))
}

fn escape_html_text(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Formatting tags Markdown has no marks for; they stand in the note as they are.
const PLAIN_TAGS: [&str; 4] = ["sub", "sup", "u", "s"];

/// The first `mark` at or after `from` that can close formatting: not after a space, nor right at `from`.
fn closing(chars: &[char], from: usize, mark: &[char]) -> Option<usize> {
    (from + 1..(chars.len() + 1).saturating_sub(mark.len()))
        .find(|&j| chars[j..].starts_with(mark) && !chars[j - 1].is_whitespace() && chars[j - 1] != '\\')
}

fn format_inline_md_to_html(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let text = |a: usize, b: usize| chars[a..b].iter().collect::<String>();
    let opens = |i: usize| chars.get(i).is_some_and(|c| !c.is_whitespace());
    let mut out = String::new();
    let mut i = 0usize;
    'next: while i < chars.len() {
        match chars[i] {
            // A kept part: its label is not Markdown.
            '⟦' => {
                if let Some(end) = (i + 1..chars.len()).find(|&j| chars[j] == '⟧') {
                    out.push_str(&escape_html_text(&text(i, end + 1)));
                    i = end + 1;
                    continue;
                }
            }
            '`' => {
                if let Some(end) = (i + 1..chars.len()).find(|&j| chars[j] == '`') {
                    out.push_str(&format!("<code>{}</code>", escape_html_text(&text(i + 1, end))));
                    i = end + 1;
                    continue;
                }
            }
            '$' => {
                let mark: &[char] = if chars.get(i + 1) == Some(&'$') { &['$', '$'] } else { &['$'] };
                let from = i + mark.len();
                if opens(from) {
                    if let Some(end) = closing(&chars, from, mark) {
                        // "$5 and $10" is money, not math.
                        if !chars.get(end + mark.len()).is_some_and(|c| c.is_ascii_digit()) {
                            out.push_str(&format!("<span class=\"math\">${}$</span>", escape_html_text(&text(from, end))));
                            i = end + mark.len();
                            continue;
                        }
                    }
                }
            }
            '*' => {
                let (mark, tag): (&[char], _) =
                    if chars.get(i + 1) == Some(&'*') { (&['*', '*'], "strong") } else { (&['*'], "em") };
                let from = i + mark.len();
                if opens(from) {
                    if let Some(end) = closing(&chars, from, mark) {
                        out.push_str(&format!("<{tag}>{}</{tag}>", format_inline_md_to_html(&text(from, end))));
                        i = end + mark.len();
                        continue;
                    }
                }
            }
            '!' if chars.get(i + 1) == Some(&'[') => {
                let rest = text(i, chars.len());
                if let Some(c) = picture_re().captures(&rest).filter(|c| c.get(0).unwrap().start() == 0) {
                    let alt = escape_html_text(&c[1]).replace('"', "&quot;");
                    if is_picture_key(&c[2]) {
                        out.push_str(&format!("<img data-attachment-key=\"{}\" alt=\"{alt}\">", &c[2]));
                    } else {
                        // Not in Zotero yet: named, until it is.
                        out.push_str(&format!("[{alt}]"));
                    }
                    i += c[0].chars().count();
                    continue;
                }
            }
            '[' => {
                if let Some(mid) = (i + 1..chars.len()).find(|&j| chars[j] == ']') {
                    if chars.get(mid + 1) == Some(&'(') {
                        if let Some(end) = (mid + 2..chars.len()).find(|&j| chars[j] == ')') {
                            let url = text(mid + 2, end);
                            if url.starts_with("http") && !url.contains(char::is_whitespace) {
                                out.push_str(&format!(
                                    "<a href=\"{}\">{}</a>",
                                    escape_html_text(&url).replace('"', "&quot;"),
                                    format_inline_md_to_html(&text(i + 1, mid))
                                ));
                                i = end + 1;
                                continue;
                            }
                        }
                    }
                }
            }
            '<' => {
                for tag in PLAIN_TAGS {
                    for mark in [format!("<{tag}>"), format!("</{tag}>")] {
                        let n = mark.chars().count();
                        if i + n <= chars.len() && text(i, i + n) == mark {
                            out.push_str(&mark);
                            i += n;
                            continue 'next;
                        }
                    }
                }
            }
            _ => {}
        }
        // A run of marks that opened nothing is text as a whole.
        let c = chars[i];
        while i < chars.len() && chars[i] == c {
            out.push_str(&escape_html_text(&c.to_string()));
            i += 1;
            if !matches!(c, '*' | '$') {
                break;
            }
        }
    }
    out
}

/// A list item's depth, list tag and text.
fn list_item(line: &str) -> Option<(usize, &'static str, &str)> {
    let text = line.trim_start();
    let indent = line.len() - text.len();
    if let Some(rest) = text.strip_prefix("- ").or_else(|| text.strip_prefix("* ")) {
        return Some((indent, "ul", rest.trim()));
    }
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    let rest = text[digits..].strip_prefix(". ").filter(|_| (1..4).contains(&digits))?;
    Some((indent, "ol", rest.trim()))
}

/// The cells of a Markdown table row; `\|` is a bar within a cell.
fn table_cells(line: &str) -> Vec<String> {
    let line = line.trim();
    let mut cells = vec![String::new()];
    let mut chars = line.strip_prefix('|').unwrap_or(line).chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&'|') => cells.last_mut().unwrap().push(chars.next().unwrap()),
            '|' if chars.peek().is_none() => {}
            '|' => cells.push(String::new()),
            c => cells.last_mut().unwrap().push(c),
        }
    }
    cells.iter().map(|c| c.trim().to_string()).collect()
}

/// Whether a table starts at `i`: a row, with the line of dashes under it.
fn table_at(lines: &[&str], i: usize) -> bool {
    static RULE: OnceLock<regex::Regex> = OnceLock::new();
    let rule = RULE.get_or_init(|| regex::Regex::new(r"^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$").unwrap());
    lines[i].contains('|') && lines.get(i + 1).is_some_and(|l| rule.is_match(l.trim()))
}

/// Converts clean Markdown (headings, paragraphs, bold/italic/code, math, links, lists, quotes, tables,
/// pictures) to Zotero child-note HTML.
pub fn markdown_to_zotero_html(md: &str) -> String {
    let mut html = String::from("<div data-schema-version=\"8\">");
    // Lists still open, outermost first, each with its last item open.
    let mut lists: Vec<(usize, &'static str)> = Vec::new();
    let close = |lists: &mut Vec<(usize, &'static str)>, html: &mut String| {
        while let Some((_, tag)) = lists.pop() {
            html.push_str(&format!("</li></{tag}>"));
        }
    };
    let lines: Vec<&str> = md.lines().map(str::trim_end).collect();
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();
        i += 1;
        if let Some((indent, tag, text)) = list_item(line) {
            while lists.len() > 1 && indent <= lists[lists.len() - 2].0 {
                let (_, tag) = lists.pop().unwrap();
                html.push_str(&format!("</li></{tag}>"));
            }
            match lists.last().copied() {
                Some((at, _)) if indent >= at + 2 => {
                    html.push_str(&format!("<{tag}>"));
                    lists.push((indent, tag));
                }
                Some((at, open)) if open != tag => {
                    html.push_str(&format!("</li></{open}><{tag}>"));
                    lists.pop();
                    lists.push((at, tag));
                }
                Some(_) => html.push_str("</li>"),
                None => {
                    html.push_str(&format!("<{tag}>"));
                    lists.push((indent, tag));
                }
            }
            html.push_str("<li>");
            html.push_str(&format_inline_md_to_html(text));
            continue;
        }
        close(&mut lists, &mut html);
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with("```") {
            let end = (i..lines.len()).find(|&j| lines[j].trim_start().starts_with("```")).unwrap_or(lines.len());
            html.push_str(&format!("<pre><code>{}</code></pre>", escape_html_text(&lines[i..end].join("\n"))));
            i = end + 1;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("$$") {
            let mut expr = rest.to_string();
            let mut end = i;
            while !expr.trim_end().ends_with("$$") && end < lines.len() {
                expr.push('\n');
                expr.push_str(lines[end]);
                end += 1;
            }
            if let Some(expr) = expr.trim_end().strip_suffix("$$").filter(|e| !e.contains("$$")) {
                html.push_str(&format!("<pre class=\"math\">$${}$$</pre>", escape_html_text(expr.trim())));
                i = end;
                continue;
            }
        }
        if trimmed == "---" {
            html.push_str("<hr>");
            continue;
        }
        let heading = [("### ", "h3"), ("## ", "h2"), ("# ", "h1")]
            .iter()
            .find_map(|(mark, tag)| trimmed.strip_prefix(mark).map(|rest| (rest, tag)));
        if let Some((rest, tag)) = heading {
            html.push_str(&format!("<{tag}>{}</{tag}>", format_inline_md_to_html(rest.trim())));
            continue;
        }
        if table_at(&lines, i - 1) {
            let head = table_cells(trimmed);
            let end = (i + 1..lines.len()).find(|&j| !lines[j].contains('|')).unwrap_or(lines.len());
            let row = |cells: Vec<String>, tag: &str| {
                let cells: String = (0..head.len())
                    .map(|n| format!("<{tag}>{}</{tag}>", format_inline_md_to_html(cells.get(n).map_or("", String::as_str))))
                    .collect();
                format!("<tr>{cells}</tr>")
            };
            let body: String = lines[i + 1..end].iter().map(|l| row(table_cells(l), "td")).collect();
            html.push_str(&format!("<table><tbody>{}{body}</tbody></table>", row(head.clone(), "th")));
            i = end;
            continue;
        }
        let quote = trimmed.starts_with('>');
        // The lines of one paragraph, or of one quote.
        let mut body = vec![trimmed];
        while i < lines.len() {
            let next = lines[i].trim();
            let ends = next.is_empty()
                || next.starts_with('>') != quote
                || next.starts_with('#')
                || next.starts_with("```")
                || next.starts_with("$$")
                || next == "---"
                || list_item(lines[i]).is_some()
                || table_at(&lines, i);
            if ends {
                break;
            }
            body.push(next);
            i += 1;
        }
        let text: Vec<String> = body
            .iter()
            .map(|l| format_inline_md_to_html(if quote { l.trim_start_matches('>').trim() } else { l }))
            .collect();
        if quote {
            let paras: Vec<String> = text.iter().filter(|l| !l.is_empty()).map(|l| format!("<p>{l}</p>")).collect();
            html.push_str(&format!("<blockquote>{}</blockquote>", paras.concat()));
        } else {
            html.push_str(&format!("<p>{}</p>", text.join("<br>")));
        }
    }
    close(&mut lists, &mut html);
    html.push_str("</div>");
    html
}

/// A part of a Zotero note that is put back on saving as Zotero had it: a picture, a table, a citation, a
/// quoted highlight, a link into Zotero. What Markdown cannot say stands in it as `⟦1: its text⟧`; plain tables
/// and pictures are written out, but counted too.
fn is_kept_part(el: scraper::ElementRef<'_>) -> bool {
    let e = el.value();
    match e.name() {
        "img" | "table" => true,
        "span" => e.attr("data-citation").is_some() || e.attr("data-annotation").is_some(),
        "a" => e.attr("href").is_some_and(|h| !h.starts_with("http")),
        _ => false,
    }
}

/// What stands in the Markdown for a kept part.
fn part_label(el: scraper::ElementRef<'_>) -> String {
    let label = match el.value().name() {
        "img" => el.value().attr("alt").filter(|a| !a.trim().is_empty()).unwrap_or("image").to_string(),
        tag => {
            let text = el.text().collect::<Vec<_>>().join(if tag == "table" { " " } else { "" });
            text.split_whitespace().collect::<Vec<_>>().join(" ")
        }
    };
    label.replace(['⟦', '⟧'], "")
}

/// The Zotero key of a picture in a note.
fn picture_key<'a>(el: scraper::ElementRef<'a>) -> Option<&'a str> {
    el.value().attr("data-attachment-key").filter(|k| el.value().name() == "img" && is_picture_key(k))
}

/// The cells of a table that Markdown can say: a row of headings over plain rows as long, each cell one line.
fn plain_table<'a>(el: scraper::ElementRef<'a>) -> Option<Vec<Vec<scraper::ElementRef<'a>>>> {
    use scraper::ElementRef;
    let of = |e: ElementRef<'a>, names: &[&str]| -> Option<Vec<ElementRef<'a>>> {
        e.child_elements().map(|c| names.contains(&c.value().name()).then_some(c)).collect()
    };
    let mut rows = Vec::new();
    for part in of(el, &["thead", "tbody"])? {
        for tr in of(part, &["tr"])? {
            rows.push(of(tr, if rows.is_empty() { &["th"] } else { &["td"] })?);
        }
    }
    let width = rows.first().map_or(0, Vec::len);
    let plain = |cell: &ElementRef<'a>| {
        cell.value().attrs().next().is_none()
            && cell.child_elements().filter(|c| c.value().name() == "p").count() <= 1
            && cell.descendent_elements().skip(1).all(|e| {
                matches!(e.value().name(), "p" | "strong" | "b" | "em" | "i" | "code" | "span" | "a" | "strike" | "del" | "sub" | "sup" | "u" | "s")
                    && !is_kept_part(e)
            })
    };
    (width > 1 && rows.iter().all(|r| r.len() == width && r.iter().all(plain))).then_some(rows)
}

/// The kept parts of a note, in the order their numbers count them.
struct KeptPart {
    html: String,
    label: String,
    picture: Option<String>,
}

fn kept_parts(html: &str) -> Vec<KeptPart> {
    fn walk(el: scraper::ElementRef<'_>, out: &mut Vec<KeptPart>) {
        for child in el.child_elements() {
            if is_kept_part(child) {
                out.push(KeptPart {
                    html: child.html(),
                    label: escape_html_text(&part_label(child)),
                    picture: picture_key(child).map(String::from),
                });
            } else {
                walk(child, out);
            }
        }
    }
    let mut out = Vec::new();
    walk(scraper::Html::parse_fragment(html).root_element(), &mut out);
    out
}

/// The note HTML for `md`, with the parts it names taken from `old`, the note as Zotero has it.
fn note_html(md: &str, old: &str) -> String {
    static KEPT: OnceLock<regex::Regex> = OnceLock::new();
    static PICTURE: OnceLock<regex::Regex> = OnceLock::new();
    let re = KEPT.get_or_init(|| regex::Regex::new(r"(<p>)?⟦(\d+): ([^⟧]*)⟧(</p>)?").unwrap());
    let parts = kept_parts(old);
    let html = markdown_to_zotero_html(md);
    // Pictures that were there keep their size and what else Zotero knows of them.
    let pictures = PICTURE.get_or_init(|| regex::Regex::new(r#"<img data-attachment-key="([A-Z0-9]{8})" alt="[^"]*">"#).unwrap());
    let html = pictures.replace_all(&html, |c: &regex::Captures<'_>| {
        parts.iter().find(|p| p.picture.as_deref() == Some(&c[1])).map_or_else(|| c[0].to_string(), |p| p.html.clone())
    });
    let mut html = re
        .replace_all(&html, |c: &regex::Captures<'_>| {
            let (open, close) = (c.get(1).map_or("", |m| m.as_str()), c.get(4).map_or("", |m| m.as_str()));
            // The numbers may be from before a part was put in or taken out: then it is known by what it says.
            let numbered = c[2].parse::<usize>().ok().and_then(|n| parts.get(n.wrapping_sub(1)));
            let part = numbered
                .filter(|p| p.label == c[3])
                .or_else(|| parts.iter().find(|p| p.label == c[3]))
                .or(numbered);
            match part.map(|p| &p.html) {
                // A table is a block of its own, not part of a paragraph.
                Some(p) if p.starts_with("<table") && !open.is_empty() && !close.is_empty() => p.clone(),
                Some(p) => format!("{open}{p}{close}"),
                None => format!("{open}{}{close}", &c[3]),
            }
        })
        .into_owned();
    // The outer element carries the data its citations need.
    let old = scraper::Html::parse_fragment(old);
    let outer = old.root_element().child_elements().next().filter(|e| e.value().attr("data-schema-version").is_some());
    if let Some(outer) = outer {
        let attrs: String = outer
            .value()
            .attrs()
            .map(|(k, v)| format!(" {k}=\"{}\"", escape_html_text(v).replace('"', "&quot;")))
            .collect();
        html = html.replacen("<div data-schema-version=\"8\">", &format!("<div{attrs}>"), 1);
    }
    html
}

/// Converts Zotero child-note HTML to clean, editable Markdown.
pub fn zotero_html_to_markdown(html: &str) -> String {
    use scraper::{ElementRef, Html, Node};
    /// Starts a new line, unless one was just started.
    fn fresh_line(out: &mut String) {
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
    }
    fn one_line(s: &str) -> String {
        s.split_whitespace().collect::<Vec<_>>().join(" ")
    }
    fn children(el: ElementRef<'_>, out: &mut String, kept: &mut usize) {
        for c in el.children() {
            match c.value() {
                // A line break in the HTML is only a space.
                Node::Text(t) => out.push_str(&t.text.replace('\n', " ")),
                Node::Element(_) => {
                    if let Some(child) = ElementRef::wrap(c) {
                        walk(child, out, kept);
                    }
                }
                _ => {}
            }
        }
    }
    fn inner(el: ElementRef<'_>, kept: &mut usize) -> String {
        let mut s = String::new();
        children(el, &mut s, kept);
        s
    }
    /// `mark` around the text, with the spaces at its ends left outside, where Markdown wants them.
    fn wrap(el: ElementRef<'_>, open: &str, close: &str, out: &mut String, kept: &mut usize) {
        let s = inner(el, kept);
        let t = s.trim();
        if t.is_empty() {
            out.push_str(&s);
            return;
        }
        let lead = s.len() - s.trim_start().len();
        out.push_str(&s[..lead]);
        out.push_str(&format!("{open}{t}{close}"));
        out.push_str(&s[lead + t.len()..]);
    }
    fn list(el: ElementRef<'_>, depth: usize, out: &mut String, kept: &mut usize) {
        let ordered = el.value().name() == "ol";
        for (n, li) in el.child_elements().filter(|c| c.value().name() == "li").enumerate() {
            let (mut text, mut nested) = (String::new(), String::new());
            for c in li.children() {
                match (c.value(), ElementRef::wrap(c)) {
                    (Node::Text(t), _) => text.push_str(&t.text),
                    (_, Some(e)) if matches!(e.value().name(), "ul" | "ol") => list(e, depth + 1, &mut nested, kept),
                    (_, Some(e)) => walk(e, &mut text, kept),
                    _ => {}
                }
            }
            let mark = if ordered { format!("{}.", n + 1) } else { "-".into() };
            out.push_str(&format!("{}{mark} {}\n{nested}", "   ".repeat(depth), one_line(&text)));
        }
    }
    fn walk(el: ElementRef<'_>, out: &mut String, kept: &mut usize) {
        let tag = el.value().name();
        if is_kept_part(el) {
            *kept += 1;
            if let Some(key) = picture_key(el) {
                out.push_str(&format!("![{}](note-image:{key})", part_label(el).replace(['[', ']', '\n'], " ").trim()));
                return;
            }
            if let Some(rows) = (tag == "table").then(|| plain_table(el)).flatten() {
                fresh_line(out);
                for (n, row) in rows.into_iter().enumerate() {
                    let cells: Vec<String> =
                        row.iter().map(|c| one_line(&inner(*c, kept)).replace('|', "\\|")).collect();
                    out.push_str(&format!("{}| {} |\n", if n == 0 { "\n" } else { "" }, cells.join(" | ")));
                    if n == 0 {
                        out.push_str(&format!("|{}\n", " --- |".repeat(cells.len())));
                    }
                }
                out.push('\n');
                return;
            }
            let part = format!("⟦{kept}: {}⟧", part_label(el));
            if tag == "table" {
                out.push_str(&format!("\n\n{part}\n\n"));
            } else {
                out.push_str(&part);
            }
            return;
        }
        match tag {
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                fresh_line(out);
                let marks = "#".repeat(tag[1..].parse::<usize>().unwrap_or(3).min(3));
                out.push_str(&format!("\n{marks} {}\n\n", one_line(&inner(el, kept))));
            }
            "p" => {
                fresh_line(out);
                let s = inner(el, kept);
                out.push_str(s.trim());
                out.push_str("\n\n");
            }
            "br" => out.push('\n'),
            "hr" => {
                fresh_line(out);
                out.push_str("\n---\n\n");
            }
            "strong" | "b" => wrap(el, "**", "**", out, kept),
            "em" | "i" => wrap(el, "*", "*", out, kept),
            "code" => wrap(el, "`", "`", out, kept),
            "strike" | "del" => wrap(el, "<s>", "</s>", out, kept),
            t if PLAIN_TAGS.contains(&t) => wrap(el, &format!("<{t}>"), &format!("</{t}>"), out, kept),
            "a" => {
                let href = el.value().attr("href").unwrap_or_default();
                let text = inner(el, kept);
                if href.is_empty() || text.trim() == href {
                    out.push_str(&text);
                } else {
                    let href = href.replace(' ', "%20").replace('(', "%28").replace(')', "%29");
                    out.push_str(&format!("[{}]({href})", text.trim()));
                }
            }
            "pre" => {
                fresh_line(out);
                let text: String = el.text().collect();
                if el.value().classes().any(|c| c == "math") {
                    out.push_str(&format!("\n{}\n\n", text.trim()));
                } else {
                    out.push_str(&format!("\n```\n{}\n```\n\n", text.trim_end_matches('\n')));
                }
            }
            "ul" | "ol" => {
                fresh_line(out);
                list(el, 0, out, kept);
                out.push('\n');
            }
            "blockquote" => {
                fresh_line(out);
                for l in inner(el, kept).lines().map(str::trim).filter(|l| !l.is_empty()) {
                    out.push_str(&format!("> {l}\n"));
                }
                out.push('\n');
            }
            _ => children(el, out, kept),
        }
    }
    let frag = Html::parse_fragment(html);
    let mut out = String::new();
    walk(frag.root_element(), &mut out, &mut 0);
    // Collapse excessive blank lines while preserving intentional paragraph breaks.
    let mut lines: Vec<&str> = Vec::new();
    for l in out.lines().map(str::trim_end) {
        if !l.is_empty() || lines.last().is_some_and(|p| !p.is_empty()) {
            lines.push(l);
        }
    }
    lines.join("\n").trim().to_string()
}

// ---- Pictures in notes ----------------------------------------------------------------------

/// A picture in a note's Markdown: `![Figure 2](note-image:…)`, by its Zotero key, or until it has one by the
/// MD5 of its file.
fn picture_re() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"!\[([^\]\n]*)\]\(note-image:([0-9a-f]{32}|[A-Z0-9]{8})\)").unwrap())
}

/// Whether a picture goes by its Zotero key, not by the MD5 it has until then.
fn is_picture_key(id: &str) -> bool {
    id.len() == 8 && id.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

/// The text of a note for reading without its pictures: they are named instead.
pub fn without_pictures(md: &str) -> String {
    picture_re().replace_all(md, "[$1]").into_owned()
}

fn pictures_dir(library: &Library) -> PathBuf {
    library.root().join("note-images")
}

fn picture_type(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some(("image/png", "png")),
        [0xff, 0xd8, 0xff, ..] => Some(("image/jpeg", "jpg")),
        [b'G', b'I', b'F', b'8', ..] => Some(("image/gif", "gif")),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some(("image/webp", "webp")),
        _ => None,
    }
}

/// Keeps a picture (a data URL) for a note and returns the name the note gives it.
pub fn add_note_picture(library: &Library, data_url: &str) -> Result<String, String> {
    use base64::Engine as _;
    let bytes = data_url
        .split_once(";base64,")
        .and_then(|(_, b)| base64::engine::general_purpose::STANDARD.decode(b).ok())
        .filter(|b| picture_type(b).is_some())
        .ok_or("That picture can't be read")?;
    let id = md5_hex(&bytes);
    write_private(&pictures_dir(library).join(&id), &bytes).map_err(|_| "Couldn't save the picture".to_string())?;
    Ok(id)
}

/// A picture of a note as a data URL: kept here, in Zotero's folder on this Mac, or downloaded once.
pub fn note_picture(library: &Library, store: &Store, id: &str) -> Result<String, String> {
    use base64::Engine as _;
    if !picture_re().is_match(&format!("![](note-image:{id})")) {
        return Err("Invalid picture".into());
    }
    let path = pictures_dir(library).join(id);
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(_) if is_picture_key(id) => {
            let (user_id, key, settings) = require_auth(store)?;
            let folder = Path::new(settings.local_dir.trim()).join("storage").join(id);
            let local = (!settings.local_dir.trim().is_empty())
                .then(|| std::fs::read_dir(folder).ok())
                .flatten()
                .and_then(|d| d.flatten().filter_map(|e| std::fs::read(e.path()).ok()).find(|b| picture_type(b).is_some()));
            let bytes = match local {
                Some(b) => b,
                None => load_attachment_pdf(&user_id, &key, &settings, store.webdav_password().as_deref(), id)?.0,
            };
            if picture_type(&bytes).is_some() {
                let _ = write_private(&path, &bytes);
            }
            bytes
        }
        Err(_) => return Err("The picture is no longer here".into()),
    };
    let (mime, _) = picture_type(&bytes).ok_or("That picture can't be read")?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// A picture sent to Zotero for one note. `there`: its file is, too.
#[derive(Serialize, Deserialize, Clone)]
struct SentPicture {
    note: String,
    md5: String,
    key: String,
    there: bool,
}

/// Held while pictures are sent, so that none goes twice.
static SENDING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Held while a paper's notes file is read and written back, never during a request to Zotero.
static NOTES_FILE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Reads the notes, changes them and saves them, with nothing else writing in between.
fn update_local_notes(library: &Library, doc_id: &str, change: impl FnOnce(&mut Vec<PaperNote>)) -> Result<Vec<PaperNote>, String> {
    let _held = NOTES_FILE.lock().unwrap_or_else(|e| e.into_inner());
    crate::library::check_readable(&notes_path(library, doc_id))?;
    let before = read_notes(library, doc_id);
    let mut notes = before.clone();
    change(&mut notes);
    if notes != before {
        let bytes = serde_json::to_vec_pretty(&notes).map_err(|_| "Couldn't serialize notes".to_string())?;
        crate::library::write_durable(&notes_path(library, doc_id), &bytes).map_err(|_| "Couldn't save local notes".to_string())?;
    }
    Ok(notes)
}

/// The tag by which Questions and Ideas are found again among the notes of a library.
const RESEARCH_TAG: &str = "Readdikulus Research";

/// The Zotero account and item a paper's notes go to. Questions and Ideas have no item, so their `parent` is empty.
struct NoteHome {
    api: Api,
    parent: String,
    settings: Settings,
    webdav_pass: Option<String>,
    pictures: PathBuf,
}

/// A note as Zotero has it now.
#[derive(Clone)]
struct RemoteNote {
    version: u64,
    html: String,
    date: String,
}

impl RemoteNote {
    fn of(v: &serde_json::Value) -> Self {
        Self {
            version: version_of(v),
            html: v["data"]["note"].as_str().unwrap_or_default().to_string(),
            date: v["data"]["dateModified"].as_str().map(String::from).unwrap_or_else(annotations::now_iso),
        }
    }

    fn markdown(&self) -> String {
        zotero_html_to_markdown(&self.html)
    }

    /// It as a note here, beside `others`.
    fn note(&self, others: &[PaperNote], key: &str) -> PaperNote {
        PaperNote {
            id: if others.iter().any(|n| n.id == key) { annotations::new_local_id() } else { key.to_string() },
            zotero_key: Some(key.to_string()),
            zotero_version: Some(self.version),
            markdown: self.markdown(),
            date_modified: self.date.clone(),
            sync_state: SyncState::Synced,
            base: Some(self.markdown()),
            new_key: None,
            problem: None,
        }
    }
}

/// What became of a note that was written to Zotero. `missing`: why not all of its pictures are there.
struct Written {
    version: u64,
    markdown: String,
    /// The same as Zotero has it.
    base: String,
    missing: Option<PushError>,
}

impl NoteHome {
    fn of(library: &Library, store: &Store, doc_id: &str) -> Option<Self> {
        let (api, user_id, settings) = connect(store).ok()?;
        let link = match library.zotero_link(doc_id) {
            None if doc_id == crate::research::HOME => library.link_research(&user_id).ok()?,
            link => link?,
        };
        Some(Self { api, parent: link.item_key, settings, webdav_pass: store.webdav_password(), pictures: pictures_dir(library) })
    }



    /// All notes of the paper's item, by key.
    fn list(&self) -> Result<HashMap<String, RemoteNote>, PushError> {
        let path = match self.parent.as_str() {
            "" => format!("items/top?itemType=note&tag={}", RESEARCH_TAG.replace(' ', "%20")),
            parent => format!("items/{parent}/children?itemType=note"),
        };
        let all = match self.api.list(&path) {
            Err(PushError::Gone) => return Err(PushError::Gone),
            all => all?.items,
        };
        let notes = all.iter().filter(|v| v["data"]["itemType"] == "note" && !in_trash(v));
        Ok(notes.filter_map(|v| Some((v["data"]["key"].as_str().filter(|k| valid_zotero_key(k))?.to_string(), RemoteNote::of(v)))).collect())
    }

    /// The note, or `None` when it is gone or in the trash there.
    fn read(&self, note: &str) -> Result<Option<RemoteNote>, PushError> {
        Ok(self.api.object(&format!("items/{note}"))?.as_ref().map(RemoteNote::of))
    }

    /// Sends the pictures in `md` that `note` does not have in Zotero yet. Returns the text with the keys they
    /// have there, and what kept one from getting there.
    fn send_pictures(&self, note: &str, md: &str, was: &str) -> (String, Option<PushError>) {
        if !picture_re().is_match(md) {
            return (md.to_string(), None);
        }
        let _one = SENDING.lock().unwrap_or_else(|e| e.into_inner());
        let known: Vec<String> = kept_parts(was).into_iter().filter_map(|p| p.picture).collect();
        let list = self.pictures.join("sent.json");
        let mut sent: Vec<SentPicture> = std::fs::read(&list).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let mut missing = None;
        let text = picture_re().replace_all(md, |c: &regex::Captures<'_>| {
            let id = &c[2];
            if known.iter().any(|k| k == id) {
                return c[0].to_string();
            }
            // One of another note, or of a place this Mac has not seen, stays as it is without its file.
            let Ok(bytes) = std::fs::read(self.pictures.join(id)) else {
                if !is_picture_key(id) {
                    missing = Some(PushError::Refused("A picture in it is not on this Mac any more".into()));
                }
                return c[0].to_string();
            };
            match self.send_picture(note, &bytes, &known, &mut sent, &list) {
                Ok(key) => format!("![{}](note-image:{key})", &c[1]),
                Err(e) => {
                    missing = Some(e);
                    c[0].to_string()
                }
            }
        });
        (text.into_owned(), missing)
    }

    fn send_picture(&self, note: &str, bytes: &[u8], known: &[String], sent: &mut Vec<SentPicture>, list: &Path) -> Result<String, PushError> {
        let (mime, ext) = picture_type(bytes).ok_or_else(|| PushError::Refused("That picture can't be read".into()))?;
        let md5 = md5_hex(bytes);
        let save = |sent: &Vec<SentPicture>| {
            let _ = write_private(list, &serde_json::to_vec(sent).unwrap_or_default());
        };
        let mut at = sent.iter().position(|s| s.note == note && s.md5 == md5);
        if let Some(i) = at {
            // Zotero throws out pictures that no note shows.
            if !known.contains(&sent[i].key) && self.read(&sent[i].key)?.is_none() {
                sent.remove(i);
                at = None;
            }
        }
        let i = match at {
            Some(i) => i,
            None => {
                let (key, _) = self.post(serde_json::json!({
                    "key": new_zotero_key(),
                    "version": 0,
                    "itemType": "attachment",
                    "linkMode": "embedded_image",
                    "parentItem": note,
                    "contentType": mime,
                    "filename": format!("image.{ext}"),
                }))?;
                // Kept at once: when its file does not get there, it is sent again for the same item.
                sent.push(SentPicture { note: note.into(), md5, key, there: false });
                save(sent);
                sent.len() - 1
            }
        };
        let key = sent[i].key.clone();
        if !sent[i].there {
            upload_attachment_file(
                &self.api,
                &self.settings,
                self.webdav_pass.as_deref(),
                &key,
                &format!("image.{ext}"),
                bytes,
            )?;
            let _ = write_private(&self.pictures.join(&key), bytes);
            sent[i].there = true;
            save(sent);
        }
        Ok(key)
    }

    /// Replaces the text of `note`, read as `was`. When Zotero has that text already, nothing is sent.
    fn write(&self, note: &str, was: &RemoteNote, md: &str) -> Result<Written, PushError> {
        let (md, missing) = self.send_pictures(note, md, &was.html);
        let html = note_html(&md, &was.html);
        let base = zotero_html_to_markdown(&html);
        let version = if base == was.markdown() { was.version } else { self.patch(note, was.version, serde_json::json!({ "note": html }))? };
        Ok(Written { version, markdown: md, base, missing })
    }

    /// Changes `note` if it is still at `version`; its new version.
    fn patch(&self, note: &str, version: u64, data: serde_json::Value) -> Result<u64, PushError> {
        self.api.patch(&format!("items/{note}"), version, &data)
    }

    /// Makes an item under the key it names. `AlreadySent` when there is one.
    fn post(&self, item: serde_json::Value) -> Result<(String, Option<u64>), PushError> {
        let done = self.api.write(&[item])?.remove(0);
        done.map(|(key, version)| (key, Some(version))).map_err(|e| match e {
            // What it belongs to is missing.
            PushError::Gone => PushError::Refused(e.message()),
            e => e,
        })
    }
}

/// Lists a paper's notes as they are here. `sync_paper_notes` brings them and Zotero's together.
pub fn load_local_notes(library: &Library, doc_id: &str) -> Vec<PaperNote> {
    let mut notes = read_notes(library, doc_id);
    notes.retain(|n| n.sync_state != SyncState::PendingDelete);
    notes
}

/// A note by its id here, or by its key in Zotero.
fn place_of(notes: &[PaperNote], id: &str) -> Option<usize> {
    notes.iter().position(|n| n.id == id).or_else(|| notes.iter().position(|n| n.zotero_key.as_deref() == Some(id)))
}

/// Creates or changes a note here, at once and without asking Zotero: `sync_paper_notes` sends it. `was` is the text
/// that was edited. When the note has another one by now, from Zotero or another window, that is kept beside it.
pub fn save_paper_note(library: &Library, doc_id: &str, note_id: Option<&str>, markdown: &str, was: Option<&str>) -> Result<PaperNote, String> {
    let md = markdown.trim().to_string();
    if md.is_empty() {
        return Err("Note cannot be empty".into());
    }
    let linked = library.zotero_link(doc_id).is_some();
    let mut saved = None;
    update_local_notes(library, doc_id, |notes| {
        let known = note_id.and_then(|id| place_of(notes, id)).filter(|&i| notes[i].sync_state != SyncState::PendingDelete);
        if let Some(i) = known {
            let now = &notes[i].markdown;
            let other = was.is_some_and(|was| !same_text(&without_pictures(was), &without_pictures(now)));
            if other && !same_text(&without_pictures(&md), &without_pictures(now)) {
                let theirs = PaperNote { id: annotations::new_local_id(), ..notes[i].clone() };
                notes[i].detach();
                notes.insert(i + 1, theirs);
            }
            let n = &mut notes[i];
            if n.markdown != md {
                n.markdown = md;
                n.date_modified = annotations::now_iso();
                n.problem = None;
                n.sync_state = n.waiting(linked);
            }
            saved = Some(n.clone());
            return;
        }
        let mut n = PaperNote {
            id: annotations::new_local_id(),
            zotero_key: None,
            zotero_version: None,
            markdown: md,
            date_modified: annotations::now_iso(),
            sync_state: SyncState::Local,
            base: None,
            new_key: None,
            problem: None,
        };
        n.sync_state = n.waiting(linked);
        notes.insert(0, n.clone());
        saved = Some(n);
    })?;
    saved.ok_or_else(|| "Couldn't save local notes".to_string())
}

/// Deletes a note here. One that Zotero has, or may have, is remembered until it is in the trash there too.
pub fn delete_paper_note(library: &Library, doc_id: &str, note_id: &str) -> Result<(), String> {
    update_local_notes(library, doc_id, |notes| {
        let Some(at) = place_of(notes, note_id) else { return };
        if notes[at].zotero_key.is_some() || notes[at].new_key.is_some() {
            notes[at].sync_state = SyncState::PendingDelete;
            notes[at].problem = None;
        } else {
            notes.remove(at);
        }
    })
    .map(|_| ())
}

/// What a sync of a paper's notes came to.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct NotesSync {
    pub notes: Vec<PaperNote>,
    /// Edits and deletions that still have to go to Zotero.
    pub waiting: usize,
    /// Notes changed on both sides: the version in Zotero and the one from here are both kept.
    pub kept_both: usize,
    pub error: Option<String>,
    /// The error is not about one note: nothing goes through now.
    pub stopped: bool,
}

/// The same words and marks, whatever the line breaks and spaces: those don't survive the way to Zotero and back.
fn same_text(a: &str, b: &str) -> bool {
    a.chars().filter(|c| !c.is_whitespace()).eq(b.chars().filter(|c| !c.is_whitespace()))
}

/// Whether the note was changed in Zotero since the two were last the same. A new version alone says nothing: moving
/// or tagging it makes one too, and so does an edit from here whose reply got lost.
fn changed_there(n: &PaperNote, there: &RemoteNote) -> bool {
    if n.zotero_version == Some(there.version) {
        return false;
    }
    match &n.base {
        Some(base) => !same_text(base, &there.markdown()),
        None => !same_text(&zotero_html_to_markdown(&note_html(&n.markdown, &there.html)), &there.markdown()),
    }
}

/// Whether Zotero already has this text, apart from pictures.
fn arrived(n: &PaperNote, there: &RemoteNote) -> bool {
    let ours = zotero_html_to_markdown(&note_html(&n.markdown, &there.html));
    same_text(&without_pictures(&ours), &without_pictures(&there.markdown()))
}

/// Brings the notes here and in Zotero together. Every step is saved as it is done and can be done again, so nothing is
/// lost or doubled when the connection breaks in between; an edit made meanwhile stays and waits for the next sync.
pub fn sync_paper_notes(library: &Library, store: &Store, doc_id: &str) -> Result<NotesSync, String> {
    let lock = sync_lock(&format!("{doc_id} notes"));
    let _running = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut done = NotesSync::default();
    if library.zotero_link(doc_id).is_some_and(|l| of_other_account(&l, &store.settings().user_id)) {
        done.error = Some(OTHER_ACCOUNT.into());
    } else if let Some(home) = NoteHome::of(library, store, doc_id) {
        done.error = match home.sync(library, doc_id, &mut done.kept_both) {
            Ok(refused) => refused,
            Err(PushError::Gone) => {
                update_local_notes(library, doc_id, |notes| notes.iter_mut().filter(|n| n.waits()).for_each(|n| n.problem = Some(PAPER_GONE.into())))?;
                Some(PAPER_GONE.into())
            }
            Err(PushError::AlreadySent) => None,
            Err(PushError::Refused(e)) => Some(e),
            Err(PushError::Stop(e)) => {
                done.stopped = true;
                Some(e)
            }
        };
    }
    let all = read_notes(library, doc_id);
    done.waiting = all.iter().filter(|n| n.waits()).count();
    done.notes = all.into_iter().filter(|n| n.sync_state != SyncState::PendingDelete).collect();
    Ok(done)
}

impl NoteHome {
    /// The outcome is the first refusal, if any. An error means that nothing more goes through now.
    fn sync(&self, library: &Library, doc_id: &str, kept_both: &mut usize) -> Result<Option<String>, PushError> {
        let mut there = self.list()?;
        let mut refused = None;
        for n in read_notes(library, doc_id) {
            let known = n.zotero_key.as_ref().or(n.new_key.as_ref()).and_then(|k| there.remove(k));
            match self.settle(library, doc_id, &n, known, kept_both) {
                Ok(()) => {}
                // Changed there in the meantime: the next sync sees it.
                Err(PushError::Gone | PushError::AlreadySent) => {}
                Err(PushError::Refused(e)) => {
                    update_local_notes(library, doc_id, |notes| {
                        if let Some(now) = notes.iter_mut().find(|x| x.id == n.id && x.markdown == n.markdown) {
                            now.problem = Some(e.clone());
                        }
                    })
                    .map_err(PushError::Stop)?;
                    refused.get_or_insert(e);
                }
                Err(e) => return Err(e),
            }
        }
        let save = |change: &mut dyn FnMut(&mut Vec<PaperNote>)| update_local_notes(library, doc_id, |notes| change(notes)).map_err(PushError::Refused);
        save(&mut |notes| {
            for (key, r) in there.drain() {
                if !notes.iter().any(|n| n.zotero_key.as_ref() == Some(&key) || n.new_key.as_ref() == Some(&key)) {
                    let n = r.note(notes, &key);
                    notes.push(n);
                }
            }
            notes.sort_by(|a, b| b.date_modified.cmp(&a.date_modified));
        })?;
        Ok(refused)
    }

    /// Brings one note together with `there`, what Zotero has of it.
    fn settle(&self, library: &Library, doc_id: &str, n: &PaperNote, there: Option<RemoteNote>, kept_both: &mut usize) -> Result<(), PushError> {
        // Changes the note as it is by now; `same` when it was not edited or deleted since.
        let update = |change: &mut dyn FnMut(&mut PaperNote, bool)| {
            update_local_notes(library, doc_id, |notes| {
                if let Some(now) = notes.iter_mut().find(|x| x.id == n.id) {
                    now.problem = None;
                    let same = now.markdown == n.markdown && now.sync_state == n.sync_state;
                    change(now, same);
                }
            })
            .map(|_| ())
            .map_err(PushError::Refused)
        };
        let forget = || {
            update_local_notes(library, doc_id, |notes| notes.retain(|x| x.id != n.id || x.sync_state != n.sync_state || x.markdown != n.markdown))
                .map(|_| ())
                .map_err(PushError::Refused)
        };
        let look = |key: &str| match there.clone() {
            Some(r) => Ok(Some(r)),
            // Not listed: gone, in the trash, or moved to another item.
            None => self.read(key),
        };

        if n.sync_state == SyncState::PendingDelete {
            if let Some(key) = n.zotero_key.as_ref().or(n.new_key.as_ref()) {
                if let Some(r) = look(key)? {
                    match self.patch(key, r.version, serde_json::json!({ "deleted": 1 })) {
                        Ok(_) | Err(PushError::Gone) => {}
                        Err(e) => return Err(e),
                    }
                }
            }
            return forget();
        }

        let Some(key) = n.zotero_key.clone() else {
            return self.create(library, doc_id, n, kept_both);
        };
        let Some(r) = look(&key)? else {
            if n.sync_state == SyncState::Synced {
                return forget();
            }
            // Deleted there, but edited here since: the text goes there as a new note.
            update(&mut |now, _| now.detach())?;
            return self.create_again(library, doc_id, &n.id, kept_both);
        };
        let theirs = r.markdown();
        let changed = changed_there(n, &r);
        if n.sync_state == SyncState::Synced {
            if n.zotero_version == Some(r.version) && n.base.as_ref() == Some(&theirs) {
                return Ok(());
            }
            return update(&mut |now, same| {
                if !changed {
                    // The text stays as it was written here, with its own empty lines.
                    now.zotero_version = Some(r.version);
                    now.base = Some(theirs.clone());
                } else if same {
                    now.zotero_version = Some(r.version);
                    now.base = Some(theirs.clone());
                    now.markdown = theirs.clone();
                    now.date_modified = r.date.clone();
                }
            });
        }
        if changed && !arrived(n, &r) {
            // Edited on both sides. Neither replaces the other: Zotero's stays there and comes here, this one goes
            // there as a note of its own.
            *kept_both += 1;
            update_local_notes(library, doc_id, |notes| {
                let Some(at) = notes.iter().position(|x| x.id == n.id) else { return };
                notes[at].detach();
                let theirs = r.note(notes, &key);
                notes.insert(at + 1, theirs);
            })
            .map_err(PushError::Refused)?;
            return self.create_again(library, doc_id, &n.id, kept_both);
        }
        self.send_text(library, doc_id, n, &key, &r)
    }

    /// Writes the text of `n` over `was`, and keeps what came of it.
    fn send_text(&self, library: &Library, doc_id: &str, n: &PaperNote, key: &str, was: &RemoteNote) -> Result<(), PushError> {
        let w = self.write(key, was, &n.markdown)?;
        update_local_notes(library, doc_id, |notes| {
            let Some(now) = notes.iter_mut().find(|x| x.id == n.id) else { return };
            now.zotero_version = Some(w.version);
            now.base = Some(w.base.clone());
            now.problem = None;
            if now.markdown == n.markdown {
                now.markdown = w.markdown.clone();
                if now.sync_state != SyncState::PendingDelete {
                    now.sync_state = if w.missing.is_none() { SyncState::Synced } else { SyncState::PendingUpdate };
                }
            }
        })
        .map_err(PushError::Refused)?;
        w.missing.map_or(Ok(()), Err)
    }

    fn create_again(&self, library: &Library, doc_id: &str, id: &str, kept_both: &mut usize) -> Result<(), PushError> {
        match read_notes(library, doc_id).into_iter().find(|n| n.id == id && n.sync_state != SyncState::PendingDelete) {
            Some(n) => self.create(library, doc_id, &n, kept_both),
            None => Ok(()),
        }
    }

    /// Adds `n` to Zotero under a key that is chosen and saved here first. When the reply gets lost, the next try finds
    /// it there instead of making it twice.
    fn create(&self, library: &Library, doc_id: &str, n: &PaperNote, kept_both: &mut usize) -> Result<(), PushError> {
        // Pictures belong to a note, so they can only follow it: they are only named at first.
        let html = note_html(&without_pictures(&n.markdown), "");
        let text = zotero_html_to_markdown(&html);
        let mut key = None;
        update_local_notes(library, doc_id, |notes| {
            if let Some(now) = notes.iter_mut().find(|x| x.id == n.id && x.sync_state != SyncState::PendingDelete) {
                // What is sent under it first is kept too: should it be there already, that tells what was changed since.
                if now.new_key.is_none() {
                    now.new_key = Some(new_zotero_key());
                    now.base = Some(text.clone());
                }
                key = now.new_key.clone();
            }
        })
        .map_err(PushError::Refused)?;
        let Some(key) = key else { return Ok(()) };
        let mut item = serde_json::json!({ "key": key, "version": 0, "itemType": "note", "note": html, "tags": [], "relations": {} });
        if self.parent.is_empty() {
            item["tags"] = serde_json::json!([{ "tag": RESEARCH_TAG }]);
            item["collections"] = serde_json::json!([]);
        } else {
            item["parentItem"] = self.parent.as_str().into();
        }
        let there = match self.post(item) {
            Ok((_, version)) => RemoteNote { version: version.unwrap_or(0), html, date: annotations::now_iso() },
            Err(PushError::AlreadySent) => match self.read(&key)? {
                Some(r) => {
                    let mut known = None;
                    update_local_notes(library, doc_id, |notes| {
                        let Some(now) = notes.iter_mut().find(|x| x.id == n.id) else { return };
                        now.zotero_key = Some(key.clone());
                        now.zotero_version = None;
                        now.new_key = None;
                        if now.sync_state != SyncState::PendingDelete {
                            let as_sent = now.markdown == n.markdown && !picture_re().is_match(&n.markdown) && now.base.as_ref().is_some_and(|b| same_text(b, &text));
                            now.sync_state = if as_sent { SyncState::Synced } else { SyncState::PendingUpdate };
                        }
                        known = Some(now.clone());
                    })
                    .map_err(PushError::Refused)?;
                    return known.map_or(Ok(()), |now| self.settle(library, doc_id, &now, Some(r), kept_both));
                }
                // It got there, and was thrown away there since.
                None => {
                    return update_local_notes(library, doc_id, |notes| {
                        if let Some(now) = notes.iter_mut().find(|x| x.id == n.id) {
                            now.new_key = None;
                            now.base = None;
                        }
                    })
                    .map(|_| ())
                    .map_err(PushError::Refused)
                }
            },
            Err(e) => return Err(e),
        };
        let whole = !picture_re().is_match(&n.markdown) && arrived(n, &there);
        update_local_notes(library, doc_id, |notes| {
            let Some(now) = notes.iter_mut().find(|x| x.id == n.id) else { return };
            now.zotero_key = Some(key.clone());
            now.new_key = None;
            now.problem = None;
            now.zotero_version = Some(there.version);
            now.base = Some(there.markdown());
            if now.sync_state != SyncState::PendingDelete {
                now.sync_state = if whole && now.markdown == n.markdown { SyncState::Synced } else { SyncState::PendingUpdate };
            }
        })
        .map_err(PushError::Refused)?;
        if whole {
            return Ok(());
        }
        match self.read(&key)? {
            Some(now) => self.send_text(library, doc_id, n, &key, &now),
            None => Ok(()),
        }
    }
}

/// Changes to papers of another account than the one connected now. They stay here until it is back.
pub fn waiting_elsewhere(library: &Library, store: &Store) -> usize {
    let user_id = store.settings().user_id;
    if user_id.trim().is_empty() {
        return 0;
    }
    let theirs = |id: &String| library.zotero_link(id).is_some_and(|l| of_other_account(&l, &user_id));
    let marks = |id: String| library.annotations(&id).iter().filter(|a| a.waits()).count();
    let noted = noted_ids(library).into_iter().filter(theirs).map(|id| waiting_notes(library, &id)).sum::<usize>();
    noted + library.annotated_ids().into_iter().filter(theirs).map(marks).sum::<usize>()
}

/// How many notes of the paper are not in Zotero as they are here.
pub(crate) fn waiting_notes(library: &Library, doc_id: &str) -> usize {
    read_notes(library, doc_id).iter().filter(|n| n.waits()).count()
}

fn noted_ids(library: &Library) -> Vec<String> {
    std::fs::read_dir(library.root())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| Some(e.file_name().to_str()?.strip_suffix(".notes.json")?.to_string()))
        .collect()
}

/// Papers of this account with notes that wait to be sent, or to be deleted in Zotero.
fn papers_with_waiting_notes(library: &Library, user_id: &str) -> Vec<String> {
    let mut ids = noted_ids(library);
    ids.retain(|id| library.zotero_link(id).is_some_and(|l| !of_other_account(&l, user_id)) && waiting_notes(library, id) > 0);
    ids
}

/// Whether Zotero answers at all, found out quickly.
fn reachable() -> bool {
    authed_http().is_ok_and(|http| Api::reachable(&http, &api_base()))
}

/// Something made here that Zotero doesn't take as it is. It stays here, and the reader is told why.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncProblem {
    pub doc_id: String,
    pub title: String,
    pub id: String,
    pub note: bool,
    /// Its first words.
    pub text: String,
    pub reason: String,
}

/// All of those of this account.
pub fn sync_problems(library: &Library, store: &Store) -> Vec<SyncProblem> {
    let user_id = store.settings().user_id;
    let ours = |id: &String| library.zotero_link(id).is_some_and(|l| !of_other_account(&l, &user_id));
    let title = |id: &str| if id == crate::research::HOME { "Research".into() } else { library.meta(id).map(|m| m.title).unwrap_or_default() };
    let start = |text: &str| text.trim().chars().take(80).collect::<String>();
    let mut out = Vec::new();
    for doc_id in library.annotated_ids().into_iter().filter(ours) {
        for a in library.annotations(&doc_id) {
            let Some(reason) = a.problem.filter(|_| a.sync_state != SyncState::Synced) else { continue };
            let text = if a.text.trim().is_empty() { &a.comment } else { &a.text };
            out.push(SyncProblem { title: title(&doc_id), doc_id: doc_id.clone(), id: a.id, note: false, text: start(text), reason });
        }
    }
    for doc_id in noted_ids(library).into_iter().filter(ours) {
        for n in read_notes(library, &doc_id) {
            let Some(reason) = n.problem.filter(|_| n.sync_state != SyncState::Synced) else { continue };
            out.push(SyncProblem { title: title(&doc_id), doc_id: doc_id.clone(), id: n.id, note: true, text: start(&without_pictures(&n.markdown)), reason });
        }
    }
    out
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PendingSync {
    /// Papers whose annotations were synced, and papers whose notes were.
    pub annotations: Vec<String>,
    pub notes: Vec<String>,
    /// What still waits: notes, and papers with annotations.
    pub waiting: usize,
    pub kept_both: usize,
    /// Zotero could not be reached.
    pub offline: bool,
    pub error: Option<String>,
    pub problems: Vec<SyncProblem>,
}

/// Sends what waits in any paper. `marks`: annotations too, not only notes.
pub fn sync_pending(library: &Library, store: &Store, marks: bool) -> Result<PendingSync, String> {
    let (user_id, ..) = require_auth(store)?;
    let mut done = PendingSync::default();
    let marked = |library: &Library| if marks { papers_with_waiting_marks(library, &user_id) } else { Vec::new() };
    let papers = papers_with_waiting_notes(library, &user_id);
    let marked_now = marked(library);
    if papers.is_empty() && marked_now.is_empty() {
        done.problems = sync_problems(library, store);
        return Ok(done);
    }
    if reachable() {
        // Once nothing goes through, asking for every other paper only makes it worse.
        let mut stopped = false;
        for id in papers {
            if stopped {
                break;
            }
            let r = sync_paper_notes(library, store, &id)?;
            done.kept_both += r.kept_both;
            stopped = r.stopped;
            if r.error.is_some() {
                done.error = r.error;
            }
            done.notes.push(id);
        }
        for id in marked_now {
            if stopped {
                break;
            }
            match sync_paper_annotations(library, store, &id) {
                Ok(s) => {
                    if s.error.is_some() {
                        done.error = s.error;
                    }
                    done.annotations.push(id);
                }
                Err(e) => {
                    // A paper that is gone says nothing about the others.
                    stopped = e != PAPER_GONE;
                    done.error = Some(e);
                }
            }
        }
    } else {
        done.offline = true;
    }
    done.waiting = papers_with_waiting_notes(library, &user_id).iter().map(|id| waiting_notes(library, id)).sum::<usize>()
        + marked(library).len();
    done.problems = sync_problems(library, store);
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::annotations::{create_local, AnnotationType, CreateAnnotationInput, TextAnchor};
    use crate::pdfmap::{AnnotationPosition, PageMap, PdfMap, WordBox};
    use serde_json::{json, Value};

    thread_local! {
        pub static API_BASE: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
    }

    type OnRequest = Box<dyn FnMut(&str, &str) + Send>;

    /// A stand-in for the Zotero API that keeps annotations in memory.
    #[derive(Default)]
    struct FakeZotero {
        items: Vec<Value>,
        version: u64,
        /// Called with method and path before a request is handled, to act "during" a sync.
        on_request: Option<OnRequest>,
        /// Files that came for attachments; refused while `full`.
        files: Vec<String>,
        full: bool,
        /// Refuses creates of this annotation type.
        refuse: Option<&'static str>,
        /// Answers nothing but errors.
        down: bool,
        /// Answers the next requests with these codes instead; 0 closes the connection.
        stumble: Vec<u16>,
        /// Does what it is asked in this many writes, but the reply gets lost.
        lose_replies: usize,
        /// The version the request being handled says it knows.
        if_version: Option<u64>,
        known_version: Option<u64>,
        /// Says when nothing changed since a version. Only right when every change of `items` raises `version`.
        versioned: bool,
        requests: usize,
        writes: usize,
        /// How many there are of what was last listed.
        total: usize,
    }

    impl FakeZotero {
        /// One of the objects of a POST: made, changed, or refused.
        fn write(&mut self, mut data: Value) -> (u16, Value) {
            let kind = data["annotationType"].as_str().unwrap_or_default().to_string();
            if self.refuse == Some(kind.as_str()) && !kind.is_empty() || (kind == "note" && data.get("annotationText").is_some()) {
                return (400, Value::Null);
            }
            if let Some(at) = self.items.iter().position(|i| i["key"] == data["key"]) {
                let item = &mut self.items[at];
                if data["version"] != item["version"] {
                    return (412, Value::Null);
                }
                let old = item["data"].clone();
                for (k, v) in data.as_object().unwrap().iter().filter(|(k, _)| *k != "version") {
                    item["data"][k] = v.clone();
                }
                if item["data"] == old {
                    return (304, item.clone());
                }
                self.version += 1;
                item["version"] = self.version.into();
                return (200, item.clone());
            }
            if data["version"].as_u64().unwrap_or(0) > 0 {
                return (404, Value::Null);
            }
            self.version += 1;
            let key = data["key"].as_str().map_or_else(|| format!("NEW{:05}", self.version), String::from);
            data["key"] = key.as_str().into();
            if data["itemType"] == "attachment" {
                // As Zotero shows it on the item, whose version stays as it was.
                for parent in self.items.iter_mut().filter(|i| i["key"] == data["parentItem"]) {
                    parent["links"]["attachment"] = json!({"href": format!("https://zotero/items/{key}"), "attachmentType": "application/pdf"});
                }
            }
            let item = json!({"key": key, "version": self.version, "data": data});
            self.items.push(item.clone());
            (200, item)
        }

        /// The same for collections, which are kept among the items as such.
        fn collections(&mut self, method: &str, rest: &str, body: &str) -> (u16, Value) {
            let of = |i: &Value| i["data"]["itemType"] == "collection";
            let key = rest.trim_start_matches('/').split(['/', '?']).next().unwrap_or_default().to_string();
            let at = self.items.iter().position(|i| of(i) && i["key"] == key.as_str());
            match method {
                "GET" if rest.contains("/items/top") => {
                    let found: Vec<Value> = self.items.iter().filter(|i| i["data"]["deleted"] != 1 && i["data"]["collections"].as_array().is_some_and(|c| c.iter().any(|c| c == key.as_str()))).cloned().collect();
                    self.total = found.len();
                    (200, found.into())
                }
                "GET" if key.is_empty() => {
                    let found: Vec<Value> = self.items.iter().filter(|i| of(i)).cloned().collect();
                    self.total = found.len();
                    (200, found.into())
                }
                "POST" => {
                    let mut data = serde_json::from_str::<Value>(body).unwrap()[0].take();
                    data["itemType"] = "collection".into();
                    match self.write(data) {
                        (200, item) => (200, json!({"successful": {"0": item}, "failed": {}})),
                        (code, _) => (200, json!({"successful": {}, "failed": {"0": {"code": code, "message": "refused"}}})),
                    }
                }
                _ => match at {
                    None => (404, Value::Null),
                    Some(at) if method == "GET" => (200, self.items[at].clone()),
                    Some(at) if self.if_version.is_some_and(|v| self.items[at]["version"] != v) => (412, Value::Null),
                    Some(at) => {
                        self.version += 1;
                        if method == "DELETE" {
                            self.items.remove(at);
                        } else {
                            for (k, v) in serde_json::from_str::<Value>(body).unwrap().as_object().unwrap() {
                                self.items[at]["data"][k] = v.clone();
                            }
                            self.items[at]["version"] = self.version.into();
                        }
                        (204, Value::Null)
                    }
                },
            }
        }

        fn handle(&mut self, method: &str, path: &str, body: &str) -> (u16, Value) {
            let at = path.rsplit('/').next().and_then(|k| self.items.iter().position(|i| i["key"] == k));
            match method {
                _ if self.down => (503, Value::Null),
                "GET" if self.versioned && self.known_version.is_some_and(|v| v >= self.version) => (304, Value::Null),
                _ if path.contains("/collections") => {
                    let rest = path.split("/collections").nth(1).unwrap_or_default().to_string();
                    self.collections(method, &rest, body)
                }
                "GET" if path.contains("/items/trash") => {
                    let keys: Vec<&str> = self.items.iter().filter(|i| i["data"]["deleted"] == 1).filter_map(|i| i["key"].as_str()).collect();
                    (200, keys.join("\n").into())
                }
                "POST" if path.ends_with("/file") => {
                    if self.full {
                        return (413, Value::Null);
                    }
                    self.files.push(path.split('/').rev().nth(1).unwrap().to_string());
                    (200, json!({"exists": 1}))
                }
                "GET" if at.is_some() => (200, self.items[at.unwrap()].clone()),
                "GET" if path.contains("/items/top?format=versions") => {
                    let own = |i: &&Value| i["data"]["parentItem"].is_null() && i["data"]["deleted"] != 1;
                    (200, self.items.iter().filter(own).map(|i| (i["key"].as_str().unwrap().to_string(), i["version"].clone())).collect::<serde_json::Map<_, _>>().into())
                }
                "GET" if path.contains("/items?format=versions") => {
                    let own = |i: &&Value| i["data"]["itemType"] == "attachment" && i["data"]["deleted"] != 1;
                    (200, self.items.iter().filter(own).map(|i| (i["key"].as_str().unwrap().to_string(), i["version"].clone())).collect::<serde_json::Map<_, _>>().into())
                }
                "GET" if path.contains("/items?") => {
                    let since = path.split("since=").nth(1).and_then(|n| n.split('&').next()?.parse().ok()).unwrap_or(0);
                    let keys = path.split("itemKey=").nth(1);
                    let own = |i: &&Value| match keys {
                        Some(keys) => keys.split(',').any(|k| i["key"] == k),
                        None => i["data"]["itemType"] == "attachment" && i["version"].as_u64().unwrap_or(0) > since,
                    };
                    self.total = self.items.iter().filter(own).count();
                    (200, Value::Array(self.items.iter().filter(own).cloned().collect()))
                }
                "GET" if path.contains("/items/top?itemType=note") => {
                    let tag = path.split("tag=").nth(1).and_then(|t| t.split('&').next()).unwrap_or_default().replace("%20", " ");
                    let tagged = |d: &Value| d["tags"].as_array().is_some_and(|all| all.iter().any(|t| t["tag"] == tag.as_str()));
                    let own = |i: &&Value| i["data"]["itemType"] == "note" && i["data"]["parentItem"].is_null() && i["data"]["deleted"] != 1 && tagged(&i["data"]);
                    self.total = self.items.iter().filter(own).count();
                    (200, Value::Array(self.items.iter().filter(own).cloned().collect()))
                }
                "GET" if path.contains("/items/top") => {
                    let since = path.split("since=").nth(1).and_then(|n| n.split('&').next()?.parse().ok()).unwrap_or(0);
                    let own = |i: &&Value| i["data"]["parentItem"].is_null() && i["version"].as_u64().unwrap_or(0) > since;
                    self.total = self.items.iter().filter(own).count();
                    (200, Value::Array(self.items.iter().filter(own).cloned().collect()))
                }
                "GET" if path.contains("/children") => {
                    let parent = path.split("/items/").nth(1).and_then(|p| p.split('/').next()).unwrap_or_default();
                    let kind = if path.contains("itemType=attachment") { "attachment" } else { "" };
                    let own = |i: &&Value| {
                        let d = &i["data"];
                        // Items made before parents mattered here count for every parent.
                        let pdf = d["itemType"] == "attachment";
                        pdf == (kind == "attachment") && d["parentItem"].as_str().is_none_or(|p| p == parent) && d["deleted"] != 1
                    };
                    let from = path.split("start=").nth(1).and_then(|n| n.parse().ok()).unwrap_or(0);
                    let limit = path.split("limit=").nth(1).and_then(|n| n.split('&').next()?.parse().ok()).unwrap_or(100);
                    self.total = self.items.iter().filter(own).count();
                    (200, Value::Array(self.items.iter().filter(own).skip(from).take(limit).cloned().collect()))
                }
                "POST" => {
                    let (mut done, mut same, mut failed) = (serde_json::Map::new(), serde_json::Map::new(), serde_json::Map::new());
                    for (i, data) in serde_json::from_str::<Vec<Value>>(body).unwrap().into_iter().enumerate() {
                        match self.write(data) {
                            (200, item) => done.insert(i.to_string(), item),
                            (304, item) => same.insert(i.to_string(), item["key"].clone()),
                            (code, _) => failed.insert(i.to_string(), json!({"code": code, "message": "refused"})),
                        };
                    }
                    (200, json!({"successful": done, "unchanged": same, "failed": failed}))
                }
                "DELETE" if path.contains("?itemKey=") => {
                    if self.if_version.is_none_or(|v| v < self.version) {
                        return (412, Value::Null);
                    }
                    self.version += 1;
                    let keys: Vec<&str> = path.split("itemKey=").nth(1).unwrap().split(',').collect();
                    self.items.retain(|i| !keys.iter().any(|k| i["key"] == *k));
                    (204, Value::Null)
                }
                "PATCH" | "DELETE" if at.is_none() => (404, Value::Null),
                "PATCH" | "DELETE" if self.if_version.is_some_and(|v| self.items[at.unwrap()]["version"] != v) => (412, Value::Null),
                "PATCH" => {
                    self.version += 1;
                    let item = &mut self.items[at.unwrap()];
                    for (k, v) in serde_json::from_str::<Value>(body).unwrap().as_object().unwrap() {
                        item["data"][k] = v.clone();
                    }
                    item["version"] = self.version.into();
                    (204, Value::Null)
                }
                "DELETE" => {
                    self.items.remove(at.unwrap());
                    (204, Value::Null)
                }
                _ => (404, Value::Null),
            }
        }
    }

    fn serve(fake: Arc<Mutex<FakeZotero>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        API_BASE.with(|b| *b.borrow_mut() = Some(base));
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                use std::io::BufRead;
                let mut stream = stream.unwrap();
                let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let mut words = line.split(' ');
                let (method, path) = (words.next().unwrap().to_string(), words.next().unwrap_or("").to_string());
                let mut len = 0usize;
                let (mut if_version, mut known_version) = (None, None);
                loop {
                    let mut h = String::new();
                    reader.read_line(&mut h).unwrap();
                    if h.trim().is_empty() {
                        break;
                    }
                    if let Some(v) = h.to_ascii_lowercase().strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap();
                    }
                    if let Some(v) = h.to_ascii_lowercase().strip_prefix("if-unmodified-since-version:") {
                        if_version = v.trim().parse().ok();
                    }
                    if let Some(v) = h.to_ascii_lowercase().strip_prefix("if-modified-since-version:") {
                        known_version = v.trim().parse().ok();
                    }
                }
                let mut body = vec![0; len];
                reader.read_exact(&mut body).unwrap();
                // Taken out while it runs, since it edits the library the sync is working on.
                let hook = fake.lock().unwrap().on_request.take();
                if let Some(mut hook) = hook {
                    hook(&method, &path);
                    fake.lock().unwrap().on_request = Some(hook);
                }
                let mut fake = fake.lock().unwrap();
                fake.requests += 1;
                if !fake.stumble.is_empty() {
                    let code = fake.stumble.remove(0);
                    if code > 0 {
                        let _ = write!(stream, "HTTP/1.1 {code} X\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    }
                    continue;
                }
                (fake.if_version, fake.known_version) = (if_version, known_version);
                let (code, reply) = fake.handle(&method, &path, &String::from_utf8(body).unwrap());
                // Zotero names it in both places.
                fake.items.iter_mut().for_each(|i| i["data"]["version"] = i["version"].clone());
                (fake.if_version, fake.known_version) = (None, None);
                if method != "GET" {
                    fake.writes += 1;
                    if fake.lose_replies > 0 {
                        fake.lose_replies -= 1;
                        continue;
                    }
                }
                let found = if reply.is_array() { fake.total } else { 0 };
                let reply = match reply {
                    _ if matches!(code, 204 | 304) => String::new(),
                    Value::String(text) => text,
                    reply => reply.to_string(),
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {code} X\r\nLast-Modified-Version: {}\r\nTotal-Results: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                    fake.version,
                    found,
                    reply.len(),
                );
            }
        });
    }

    const PAPER: &str = "zotero-item0001";

    /// The whole way of an opened arXiv paper into Zotero, but for Zotero itself.
    #[test]
    #[ignore = "asks arXiv for the paper's details"]
    fn live_add_an_opened_paper() {
        let (library, store, fake) = synced_library("add-opened");
        let asked = Arc::new(Mutex::new(Vec::<String>::new()));
        let log = asked.clone();
        fake.lock().unwrap().on_request = Some(Box::new(move |method, path| {
            log.lock().unwrap().push(format!("{method} {}", path.split("/users/1").last().unwrap().split('?').next().unwrap()));
        }));
        let (user_id, ..) = require_auth(&store).unwrap();
        write_private(&store.index_path(&user_id), &serde_json::to_vec(&DiskLibraryIndex { format: INDEX_FORMAT, version: 1, ..Default::default() }).unwrap()).unwrap();
        let mut doc = library.doc(PAPER).unwrap().as_ref().clone();
        doc.id = "arxiv-1706.03762".into();
        doc.source = "arXiv:1706.03762".into();
        library.save(&doc).unwrap();
        library.save_pdf(&doc.id, b"%PDF-1.4 the one here already").unwrap();
        library.update_annotations(&doc.id, |all| all.push(serde_json::from_value(json!({"id": "mine", "annotationType": "highlight", "text": "features"})).unwrap())).unwrap();

        let started = Instant::now();
        let added = add_existing_doc_to_zotero(&library, &store, &doc.id, &[]).unwrap();
        println!("{:?} {:?}", started.elapsed(), asked.lock().unwrap());
        assert_eq!(added.moved, ["arxiv-1706.03762"]);
        assert_eq!(library.annotations(&added.meta.id).len(), 1);
        let link = library.zotero_link(&added.meta.id).unwrap();
        assert_eq!(fake.lock().unwrap().files, [link.attachment_key.clone()]);
        assert_eq!(library.pdf_cache_path(&added.meta.id).and_then(|p| std::fs::read(p).map_err(|e| e.to_string())).unwrap(), b"%PDF-1.4 the one here already");
        // The list has it with its file, though the list was not read anew.
        let listed = list_all_items(&store, false).unwrap();
        assert_eq!(listed.iter().map(|i| (i.key.as_str(), i.attachment_key.as_deref())).collect::<Vec<_>>(), [(link.item_key.as_str(), Some(link.attachment_key.as_str()))]);
        assert!(listed[0].title.contains("Attention"), "{}", listed[0].title);
        // Added once more, it is found and nothing is made twice.
        library.save(&doc).unwrap();
        library.save_pdf(&doc.id, b"%PDF-1.4 the one here already").unwrap();
        let writes = fake.lock().unwrap().writes;
        assert_eq!(add_existing_doc_to_zotero(&library, &store, &doc.id, &[]).unwrap().meta.id, added.meta.id);
        let again = fake.lock().unwrap();
        assert!(again.writes <= writes + 1 && again.items.len() == 2, "{} {}", again.writes - writes, again.items.len());
    }

    #[test]
    fn a_paper_just_added_joins_the_saved_list() {
        let (_library, store, fake) = synced_library("one-item");
        let item = |key: &str, title: &str| serde_json::json!({
            "key": key, "version": 5,
            "data": {"key": key, "itemType": "preprint", "title": title, "url": "https://arxiv.org/abs/2501.09747"},
            "links": {"attachment": {"href": "https://api.zotero.org/users/1/items/PDFPDF01", "attachmentType": "application/pdf", "title": "a.pdf"}},
        });
        let (user_id, ..) = require_auth(&store).unwrap();
        let old = parse_zotero_item_fast(&item("AAAAAAA2", "Old"), &HashSet::new()).unwrap();
        let mut stale = parse_zotero_item_fast(&item("BBBBBBB2", "New"), &HashSet::new()).unwrap();
        stale.attachment_key = None;
        let index = DiskLibraryIndex { format: INDEX_FORMAT, version: 3, items: vec![old, stale], ..Default::default() };
        write_private(&store.index_path(&user_id), &serde_json::to_vec(&index).unwrap()).unwrap();
        fake.lock().unwrap().items.push(item("BBBBBBB2", "New"));

        assert_eq!(item_of(&store, "zotero-bbbbbbb2").unwrap().attachment_key.as_deref(), Some("PDFPDF01"));
        let saved: DiskLibraryIndex = serde_json::from_slice(&std::fs::read(store.index_path(&user_id)).unwrap()).unwrap();
        let keys: Vec<_> = saved.items.iter().map(|i| (i.key.as_str(), i.attachment_key.is_some())).collect();
        assert_eq!((saved.version, keys), (3, vec![("BBBBBBB2", true), ("AAAAAAA2", true)]));
        // Not there: nothing is made up, and the list stays as it is.
        assert!(item_of(&store, "zotero-ccccccc2").is_none());
        assert!(store.index_path(&user_id).is_file());
    }

    #[test]
    fn the_saved_list_follows_zotero_and_reads_only_what_changed() {
        let (_library, store, fake) = synced_library("follow");
        store.save_settings(&Settings { user_id: "77".into(), ..store.settings() }).unwrap();
        let item = |n: u64, version: u64| json!({"key": format!("PAPER{n:03}"), "version": version, "data": {"key": format!("PAPER{n:03}"), "itemType": "preprint", "title": format!("T{n}")}});
        let asked = Arc::new(Mutex::new(Vec::<String>::new()));
        let log = asked.clone();
        {
            let mut z = fake.lock().unwrap();
            z.version = 200;
            z.items = (0..120).map(|n| item(n, n + 1)).collect();
            // Listed by Zotero, but not a paper.
            z.items.push(json!({"key": "WEBPAGE2", "version": 150, "data": {"key": "WEBPAGE2", "itemType": "attachment", "contentType": "text/html"}}));
            z.on_request = Some(Box::new(move |_, path| log.lock().unwrap().push(path.split("/users/77/").last().unwrap().to_string())));
        }
        let read = |force: bool| {
            asked.lock().unwrap().clear();
            let list = list_all_items(&store, force).unwrap();
            let keys = asked.lock().unwrap().iter().filter_map(|p| Some(p.split("itemKey=").nth(1)?.split(',').count())).sum::<usize>();
            (list, keys)
        };
        let (list, keys) = read(false);
        assert_eq!((list.len(), keys), (120, 121));

        // One edited, one in the trash, one deleted, one new, and a file for one whose version stays.
        {
            let mut z = fake.lock().unwrap();
            z.version = 210;
            z.items[3]["data"]["title"] = "Edited".into();
            z.items[3]["version"] = 201.into();
            z.items[4]["data"]["deleted"] = 1.into();
            z.items[4]["version"] = 202.into();
            z.items.remove(5);
            z.items.push(item(500, 203));
            z.items.push(json!({"key": "PDFPDF77", "version": 204, "data": {"key": "PDFPDF77", "itemType": "attachment", "contentType": "application/pdf", "filename": "six.pdf", "parentItem": "PAPER006"}}));
        }
        let (list, keys) = read(false);
        assert_eq!(keys, 2);
        let by: HashMap<&str, &ZoteroItem> = list.iter().map(|i| (i.key.as_str(), i)).collect();
        assert_eq!(by.len(), 119);
        assert!(by["PAPER003"].title == "Edited" && by.contains_key("PAPER500") && !by.contains_key("PAPER004") && !by.contains_key("PAPER005"));
        assert_eq!(by["PAPER006"].attachment_key.as_deref(), Some("PDFPDF77"));

        assert_eq!(by["PAPER006"].attachment_filename.as_deref(), Some("six.pdf"));

        // Started again, it goes on from what was saved, and reading all of it comes to the same.
        api_cache().lock().unwrap().all_items.remove("77");
        let (again, keys) = read(false);
        assert_eq!((serde_json::to_value(&again).unwrap(), keys), (serde_json::to_value(&list).unwrap(), 0));
        let (all, keys) = read(true);
        assert_eq!((serde_json::to_value(&all).unwrap(), keys), (serde_json::to_value(&list).unwrap(), 120));

        // While Zotero fails nothing is taken for read: the change is there the next time.
        {
            let mut z = fake.lock().unwrap();
            z.version = 220;
            z.items[0]["data"]["title"] = "Later".into();
            z.items[0]["version"] = 220.into();
            z.down = true;
        }
        assert!(list_all_items(&store, false).is_err());
        fake.lock().unwrap().down = false;
        assert!(read(false).0.iter().any(|i| i.title == "Later"));

        // The one on this Mac goes first; without its PDFs an item has none.
        let pdf = |key: &str, version: u64| json!({"key": key, "version": version, "data": {"key": key, "itemType": "attachment", "contentType": "application/pdf", "filename": "b.pdf", "parentItem": "PAPER006", "dateAdded": "2027"}});
        let of = |list: &[ZoteroItem]| list.iter().find(|i| i.key == "PAPER006").map(|i| (i.attachment_key.clone(), i.has_local_pdf)).unwrap();
        std::fs::create_dir_all(Path::new(&store.settings().local_dir).join("storage/PDFPDF88")).unwrap();
        invalidate_local_storage_cache();
        {
            let mut z = fake.lock().unwrap();
            z.version = 230;
            z.items.push(pdf("PDFPDF88", 230));
        }
        assert_eq!(of(&read(false).0), (Some("PDFPDF88".into()), true));
        {
            let mut z = fake.lock().unwrap();
            z.version = 240;
            z.items.retain(|i| i["key"] != "PDFPDF88");
        }
        assert_eq!(of(&read(false).0), (Some("PDFPDF77".into()), false));
        {
            let mut z = fake.lock().unwrap();
            z.version = 250;
            z.items.retain(|i| i["key"] != "PDFPDF77");
        }
        assert_eq!(of(&read(false).0), (None, false));
    }

    /// A library with one linked paper whose PDF has its words broken apart.
    fn synced_library(name: &str) -> (Arc<Library>, Store, Arc<Mutex<FakeZotero>>) {
        let dir = std::env::temp_dir().join(format!("openpaper-sync-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let library = Arc::new(Library::open(dir.join("papers")).unwrap());
        let store = Store::new(&dir);
        store.set_key(Some("testkey")).unwrap();
        // Never the Zotero folder of whoever runs this.
        std::fs::create_dir_all(dir.join("Zotero/storage")).unwrap();
        let local_dir = dir.join("Zotero").display().to_string();
        store.save_settings(&Settings { user_id: "1".into(), local_dir, ..Settings::default() }).unwrap();
        let doc = model::Doc {
            id: PAPER.into(),
            title: "T".into(),
            source: "x.pdf".into(),
            blocks: vec![model::Block::Para {
                unit: model::Unit { id: 1, sentences: vec!["We assemble features from deeper layers.".into()] },
            }],
            math: vec![],
            anchors: HashMap::new(),
            reader: 0,
            pictures: false,
        };
        library.save(&doc).unwrap();
        let words = ["We", "assem", "ble", "f", "eatures", "from", "deep", "er", "la", "yers."];
        let words = words
            .iter()
            .enumerate()
            .map(|(i, w)| WordBox { t: (*w).into(), r: [100.0 + 30.0 * i as f64, 400.0, 128.0 + 30.0 * i as f64, 410.0] })
            .collect();
        let blank = PageMap { page_index: 0, width: 612.0, height: 792.0, words: vec![] };
        let map = PdfMap { version: pdfmap::VERSION, pages: vec![blank, PageMap { page_index: 1, width: 612.0, height: 792.0, words }] };
        library.set_pdf_map(PAPER, &map).unwrap();
        library
            .set_zotero_link(
                PAPER,
                &ZoteroLink {
                    user_id: "1".into(),
                    item_key: "ITEM0001".into(),
                    attachment_key: "ATTA0001".into(),
                    collection_keys: vec![],
                    library_version: None,
                    last_synced_at: None,
                    synced: None,
                },
            )
            .unwrap();
        let fake = Arc::new(Mutex::new(FakeZotero::default()));
        serve(fake.clone());
        (library, store, fake)
    }

    fn add(library: &Library, kind: AnnotationType, text: &str, comment: &str) -> Annotation {
        let input = CreateAnnotationInput {
            annotation_type: kind,
            color: "#ffd400".into(),
            text: text.into(),
            comment: comment.into(),
            tags: vec![],
            anchor: None,
            page_hint: None,
            position: None,
            page_label: None,
        };
        let ann = create_local(input, library.zotero_link(PAPER).as_ref(), library.pdf_map(PAPER).as_deref());
        library.update_annotations(PAPER, |all| all.push(ann.clone())).unwrap();
        ann
    }

    #[test]
    fn a_note_keeps_what_markdown_cannot_say() {
        let html = r#"<div data-citation-items="%5B%5D" data-schema-version="9"><h1>Reading</h1>
<p>Loss is <span class="math">$a*b*c$</span>, see <span class="highlight" data-annotation="%7B%7D">“a <em>b</em>”</span> <span class="citation" data-citation="%7B%7D">(<span class="citation-item">Kim, 2024</span>)</span></p>
<pre class="math">$$x_1 &lt; y$$</pre>
<ul>
<li>
one <strong>bold</strong>
<ol>
<li>deep</li>
</ol>
</li>
<li>two</li>
</ul>
<table><tbody><tr><td>1</td><td>2</td></tr></tbody></table>
<p>H<sub>2</sub>O and <a href="https://a.b/c">link</a><br>next</p>
<p><img data-attachment-key="ABCD1234" width="10"></p>
</div>"#;
        let md = zotero_html_to_markdown(html);
        assert_eq!(
            md,
            "# Reading\n\nLoss is $a*b*c$, see ⟦1: “a b”⟧ ⟦2: (Kim, 2024)⟧\n\n$$x_1 < y$$\n\n- one **bold**\n   1. deep\n- two\n\n⟦3: 1 2⟧\n\nH<sub>2</sub>O and [link](https://a.b/c)\nnext\n\n![image](note-image:ABCD1234)"
        );
        let back = note_html(&md.replace("- two", "- *three* & 3 * 4"), html);
        for part in [
            r#"data-citation-items="%5B%5D""#,
            r#"<span class="math">$a*b*c$</span>"#,
            r#"<span class="citation" data-citation="%7B%7D">"#,
            "“a <em>b</em>”",
            r#"<pre class="math">$$x_1 &lt; y$$</pre>"#,
            "<ul><li>one <strong>bold</strong><ol><li>deep</li></ol></li><li><em>three</em> &amp; 3 * 4</li></ul><table>",
            "H<sub>2</sub>O",
            r#"<a href="https://a.b/c">link</a><br>next"#,
            r#"data-attachment-key="ABCD1234" width="10""#,
        ] {
            assert!(back.contains(part), "{part} missing in {back}");
        }
        assert_eq!(zotero_html_to_markdown(&back).replace("- *three* & 3 * 4", "- two"), md);
        assert_eq!(format_inline_md_to_html("costs $5 and $10 **"), "costs $5 and $10 **");
    }

    #[test]
    fn parts_put_into_a_note_leave_the_others_as_they_were() {
        let html = r#"<div data-schema-version="9"><p><span class="citation" data-citation="A">(Kim)</span> and <span class="citation" data-citation="B">(Lee)</span></p></div>"#;
        let table = "| a \\| b | $\\vert x \\vert$ |\n| --- | --- |\n| **1** |  |\n| 2 | 3 |";
        let md = format!("{table}\n\n{}", zotero_html_to_markdown(html));
        let once = note_html(&md, html);
        assert!(once.contains("<table><tbody><tr><th>a | b</th><th><span class=\"math\">$\\vert x \\vert$</span></th></tr><tr><td><strong>1</strong></td><td></td></tr>"), "{once}");
        assert!(zotero_html_to_markdown(&once).starts_with(&format!("{table}\n\n⟦2: (Kim)⟧ and ⟦3: (Lee)⟧")), "{}", zotero_html_to_markdown(&once));
        // Saved again with the numbers from before the table was there.
        let twice = note_html(&md, &once);
        assert!(twice.matches("<table>").count() == 1 && twice.contains("data-citation=\"A\"") && twice.contains("data-citation=\"B\""), "{twice}");
        // A table Markdown cannot say stays Zotero's own.
        let odd = "<div><table><tbody><tr><th>a</th><th>b</th></tr><tr><td colspan=\"2\">c</td></tr></tbody></table></div>";
        assert_eq!(zotero_html_to_markdown(odd), "⟦1: a b c⟧");
    }

    #[test]
    fn pictures_of_a_note_go_to_zotero_once() {
        let (library, store, fake) = synced_library("pictures");
        let png = |n: u8| format!("data:image/png;base64,{}", base64::Engine::encode(&base64::engine::general_purpose::STANDARD, [0x89, b'P', b'N', b'G', n]));
        let id = add_note_picture(&library, &png(1)).unwrap();
        assert_eq!(note_picture(&library, &store, &id).unwrap(), png(1));
        assert!(note_picture(&library, &store, "../../etc/passwd").is_err());
        let html = |k: &str| {
            let f = fake.lock().unwrap();
            f.items.iter().find(|i| i["key"] == k).unwrap()["data"]["note"].as_str().unwrap().to_string()
        };
        let pictures = || fake.lock().unwrap().items.iter().filter(|i| i["data"]["linkMode"] == "embedded_image").count();
        let text = format!("one\n\n![Figure 2](note-image:{id})\n\ntwo");
        let made = send_note(&library, &store, None, &text).unwrap();
        assert_eq!((made.sync_state, pictures()), (SyncState::Synced, 1), "{made:?}");
        let key = made.zotero_key.clone().unwrap();
        let item = fake.lock().unwrap().items.iter().find(|i| i["data"]["linkMode"] == "embedded_image").unwrap().clone();
        assert_eq!(item["data"]["parentItem"], key.as_str());
        let sent = item["key"].as_str().unwrap().to_string();
        assert!(html(&key).contains(&format!("<p><img data-attachment-key=\"{sent}\" alt=\"Figure 2\"></p>")), "{}", html(&key));
        assert_eq!(note_picture(&library, &store, &sent).unwrap(), png(1));

        // The editor still has the name from before: it is the same picture.
        let again = send_note(&library, &store, Some(&key), &format!("{text}!")).unwrap();
        assert_eq!((pictures(), again.markdown.contains(&sent)), (1, true));
        assert_eq!(fake.lock().unwrap().files.len(), 1);

        // No room for the file: the text goes, and the picture waits without being made twice.
        fake.lock().unwrap().full = true;
        let id = add_note_picture(&library, &png(2)).unwrap();
        let more = format!("{}\n\n![Figure 3](note-image:{id})", again.markdown);
        for _ in 0..2 {
            let n = send_note(&library, &store, Some(&key), &more).unwrap();
            assert_eq!((n.sync_state, pictures()), (SyncState::PendingUpdate, 2));
            assert!(html(&key).contains("[Figure 3]") && n.markdown.contains(&id));
        }
        fake.lock().unwrap().full = false;
        let all = sync_paper_notes(&library, &store, PAPER).unwrap().notes;
        assert_eq!((all.len(), all[0].sync_state.clone(), pictures()), (1, SyncState::Synced, 2), "{all:?}");
        assert_eq!(html(&key).matches("<img").count(), 2);

        // Taken along into another note, which needs one of its own.
        let other = send_note(&library, &store, None, &format!("![Figure 2](note-image:{sent})")).unwrap();
        assert_eq!((other.sync_state, pictures()), (SyncState::Synced, 3));
        assert!(!html(other.zotero_key.as_ref().unwrap()).contains(&sent));
        assert_eq!(without_pictures(&text), "one\n\n[Figure 2]\n\ntwo");
    }

    fn note_there(fake: &Arc<Mutex<FakeZotero>>, key: &str) -> String {
        let f = fake.lock().unwrap();
        f.items.iter().find(|i| i["key"] == key).unwrap()["data"]["note"].as_str().unwrap().to_string()
    }

    /// Notes that Zotero has and that are not in its trash.
    fn notes_there(fake: &Arc<Mutex<FakeZotero>>) -> usize {
        fake.lock().unwrap().items.iter().filter(|i| i["data"]["itemType"] == "note" && i["data"]["deleted"] != 1).count()
    }

    fn change_there(fake: &Arc<Mutex<FakeZotero>>, key: &str, data: Value) {
        fake.lock().unwrap().handle("PATCH", &format!("/users/1/items/{key}"), &data.to_string());
    }

    /// Saves a note and syncs, as the app does soon after; the note as it then is.
    fn send_note(library: &Library, store: &Store, id: Option<&str>, text: &str) -> Result<PaperNote, String> {
        let n = save_paper_note(library, PAPER, id, text, None)?;
        let all = sync_paper_notes(library, store, PAPER)?.notes;
        Ok(all.into_iter().find(|x| x.id == n.id).unwrap())
    }

    /// What the app writes for a Card, a Question and an Idea; `tests/research.test.mjs` reads the same files.
    const RESEARCH_NOTES: [&str; 3] = [include_str!("../../tests/notes/card.md"), include_str!("../../tests/notes/question.md"), include_str!("../../tests/notes/idea.md")];

    #[test]
    fn cards_questions_and_ideas_come_back_from_zotero_as_they_were() {
        for text in RESEARCH_NOTES {
            let html = note_html(text.trim(), "");
            assert_eq!(zotero_html_to_markdown(&html), text.trim(), "{html}");
        }
    }

    #[test]
    fn questions_and_ideas_are_notes_of_their_own_in_zotero() {
        use crate::research::HOME;
        let (library, store, fake) = synced_library("research");
        let sync = || sync_paper_notes(&library, &store, HOME).unwrap();
        // A note of a paper, and one of the library that is none of ours.
        send_note(&library, &store, None, "about the paper").unwrap();
        fake.lock().unwrap().handle("POST", "/users/1/items", &json!([{"key": "OTHER001", "version": 0, "itemType": "note", "note": "<p>shopping</p>", "tags": []}]).to_string());

        let q = save_paper_note(&library, HOME, None, RESEARCH_NOTES[1], None).unwrap();
        let r = sync();
        assert_eq!((r.notes.len(), r.waiting, r.error), (1, 0, None));
        let key = r.notes[0].zotero_key.clone().unwrap();
        {
            let f = fake.lock().unwrap();
            let there = &f.items.iter().find(|i| i["key"] == key.as_str()).unwrap()["data"];
            assert!(there["parentItem"].is_null() && there["tags"][0]["tag"] == RESEARCH_TAG, "{there}");
        }
        assert_eq!(load_local_notes(&library, PAPER).len(), 1);

        // Written on in Zotero, and then here while it is out of reach.
        let html = note_there(&fake, &key).replace("아직 확실하지 않다", "iPad에서 고침");
        change_there(&fake, &key, json!({ "note": html }));
        assert!(sync().notes[0].markdown.contains("iPad에서 고침"));
        fake.lock().unwrap().down = true;
        save_paper_note(&library, HOME, Some(&q.id), "# Shorter\n\nQuestion · Open", None).unwrap();
        assert!(sync().error.is_some());
        fake.lock().unwrap().down = false;
        let r = sync_pending(&library, &store, false).unwrap();
        assert_eq!((r.waiting, r.notes), (0, vec![HOME.to_string()]), "sent with everything else that waits");
        assert!(note_there(&fake, &key).contains("Shorter"));

        // Another Mac, which has none of them yet, finds them by their tag.
        let _ = std::fs::remove_file(library.root().join("research.notes.json"));
        assert_eq!(sync().notes.iter().map(|n| n.markdown.as_str()).collect::<Vec<_>>(), ["# Shorter\n\nQuestion · Open"]);

        // With another account connected they stay where they are.
        let id = load_local_notes(&library, HOME)[0].id.clone();
        save_paper_note(&library, HOME, Some(&id), "# Mine", None).unwrap();
        let writes = fake.lock().unwrap().writes;
        store.save_settings(&Settings { user_id: "2".into(), ..store.settings() }).unwrap();
        assert_eq!(sync().error.as_deref(), Some(OTHER_ACCOUNT));
        assert_eq!((fake.lock().unwrap().writes, waiting_elsewhere(&library, &store)), (writes, 1));
        store.save_settings(&Settings { user_id: "1".into(), ..store.settings() }).unwrap();

        delete_paper_note(&library, HOME, &id).unwrap();
        assert!(sync().notes.is_empty());
        assert_eq!(notes_there(&fake), 2, "the paper's and the one that is not ours");
    }

    #[test]
    fn note_edits_reach_zotero_or_wait_for_it() {
        let (library, store, fake) = synced_library("notes");
        let made = save_paper_note(&library, PAPER, None, "first", None).unwrap();
        assert_eq!((made.sync_state, fake.lock().unwrap().writes), (SyncState::PendingCreate, 0), "saved here before anything is sent");
        let made = sync_paper_notes(&library, &store, PAPER).unwrap().notes.remove(0);
        assert_eq!(made.sync_state, SyncState::Synced);
        let key = made.zotero_key.clone().unwrap();
        let edited = send_note(&library, &store, Some(&made.id), "second").unwrap();
        assert_eq!((edited.id.as_str(), edited.zotero_key.as_ref(), edited.sync_state), (made.id.as_str(), Some(&key), SyncState::Synced));
        assert!(note_there(&fake, &key).contains("second"));

        // Zotero is out of reach: an edit and a new note stay, also through syncs.
        fake.lock().unwrap().down = true;
        save_paper_note(&library, PAPER, Some(&made.id), "third", None).unwrap();
        let new = save_paper_note(&library, PAPER, None, "new one", None).unwrap();
        for _ in 0..2 {
            let r = sync_paper_notes(&library, &store, PAPER).unwrap();
            assert!(r.waiting == 2 && r.notes.len() == 2 && r.error.is_some(), "{r:#?}");
        }
        fake.lock().unwrap().down = false;
        let r = sync_pending(&library, &store, false).unwrap();
        assert_eq!((r.waiting, r.notes.as_slice(), r.error), (0, [PAPER.to_string()].as_slice(), None));
        assert!(note_there(&fake, &key).contains("third") && notes_there(&fake) == 2);
        assert!(load_local_notes(&library, PAPER).iter().any(|n| n.id == new.id && n.sync_state == SyncState::Synced));

        // Changed on both sides: both texts are kept, and the one being written keeps its place here.
        save_paper_note(&library, PAPER, Some(&made.id), "mine", None).unwrap();
        change_there(&fake, &key, json!({"note": "<p>theirs</p>"}));
        let r = sync_paper_notes(&library, &store, PAPER).unwrap();
        assert_eq!((r.kept_both, r.notes.len(), notes_there(&fake)), (1, 3, 3));
        assert_eq!(r.notes.iter().find(|n| n.id == made.id).unwrap().markdown, "mine");
        assert!(r.notes.iter().any(|n| n.markdown == "theirs") && note_there(&fake, &key).contains("theirs"));
        assert_eq!(sync_paper_notes(&library, &store, PAPER).unwrap().kept_both, 0);

        // Changed only there: taken over.
        let mine = load_local_notes(&library, PAPER).into_iter().find(|n| n.id == made.id).unwrap();
        change_there(&fake, mine.zotero_key.as_ref().unwrap(), json!({"note": "<p>on the phone</p>"}));
        let all = sync_paper_notes(&library, &store, PAPER).unwrap().notes;
        assert_eq!(all.iter().find(|n| n.id == made.id).unwrap().markdown, "on the phone");
    }

    #[test]
    fn what_waits_for_one_account_is_never_sent_to_another() {
        let (library, store, fake) = synced_library("accounts");
        let edited = add(&library, AnnotationType::Highlight, "We assemble features", "");
        let dropped = add(&library, AnnotationType::Highlight, "from deeper layers", "");
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let note = send_note(&library, &store, None, "one").unwrap();
        library
            .update_annotations(PAPER, |all| {
                let of = |all: &mut Vec<Annotation>, id: &str| all.iter().position(|a| a.is(id)).unwrap();
                let (e, d) = (of(all, &edited.id), of(all, &dropped.id));
                all[e].comment = "edited".into();
                all[e].sync_state = SyncState::PendingUpdate;
                all[d].sync_state = SyncState::PendingDelete;
            })
            .unwrap();
        save_paper_note(&library, PAPER, Some(&note.id), "two", None).unwrap();
        let (marks, notes) = (library.annotations(PAPER), load_local_notes(&library, PAPER));
        let account = |id: &str| store.save_settings(&Settings { user_id: id.into(), ..store.settings() }).unwrap();

        // Another account, which has none of this.
        let theirs = std::mem::take(&mut fake.lock().unwrap().items);
        let writes = fake.lock().unwrap().writes;
        account("2");
        assert_eq!(sync_paper_annotations(&library, &store, PAPER).unwrap_err(), OTHER_ACCOUNT);
        assert_eq!(sync_paper_notes(&library, &store, PAPER).unwrap().error.as_deref(), Some(OTHER_ACCOUNT));
        let r = sync_pending(&library, &store, true).unwrap();
        assert_eq!((r.waiting, r.annotations.len() + r.notes.len(), r.error), (0, 0, None));
        assert_eq!(waiting_elsewhere(&library, &store), 3);
        assert_eq!((library.annotations(PAPER), load_local_notes(&library, PAPER), fake.lock().unwrap().writes), (marks, notes, writes));

        // Back again: all of it goes where it was meant to.
        fake.lock().unwrap().items = theirs;
        account("1");
        assert_eq!(waiting_elsewhere(&library, &store), 0);
        let r = sync_pending(&library, &store, true).unwrap();
        assert_eq!((r.waiting, r.error), (0, None));
        let left = library.annotations(PAPER);
        assert_eq!((left.len(), left[0].sync_state, left[0].comment.as_str()), (1, SyncState::Synced, "edited"));
        let f = fake.lock().unwrap();
        assert_eq!(f.items.iter().filter(|i| i["data"]["itemType"] == "annotation" && i["data"]["deleted"] != 1).count(), 1);
        drop(f);
        assert!(note_there(&fake, note.zotero_key.as_ref().unwrap()).contains("two"));
    }

    #[test]
    fn a_note_deleted_offline_stays_deleted() {
        let (library, store, fake) = synced_library("notes-deleted");
        let one = send_note(&library, &store, None, "one").unwrap();
        let two = send_note(&library, &store, None, "two").unwrap();
        fake.lock().unwrap().down = true;
        delete_paper_note(&library, PAPER, &one.id).unwrap();
        for _ in 0..2 {
            assert_eq!(sync_paper_notes(&library, &store, PAPER).unwrap().notes.len(), 1);
        }
        fake.lock().unwrap().down = false;
        let r = sync_pending(&library, &store, false).unwrap();
        assert_eq!((r.waiting, notes_there(&fake), load_local_notes(&library, PAPER).len()), (0, 1, 1));
        // Trashed in Zotero: gone here too, unless it was edited here since.
        change_there(&fake, two.zotero_key.as_ref().unwrap(), json!({"deleted": 1}));
        save_paper_note(&library, PAPER, Some(&two.id), "two, edited", None).unwrap();
        let all = sync_paper_notes(&library, &store, PAPER).unwrap().notes;
        assert_eq!((all.len(), all[0].markdown.as_str(), all[0].id.as_str(), notes_there(&fake)), (1, "two, edited", two.id.as_str(), 1));
        change_there(&fake, all[0].zotero_key.as_ref().unwrap(), json!({"deleted": 1}));
        assert!(sync_paper_notes(&library, &store, PAPER).unwrap().notes.is_empty());
    }

    #[test]
    fn a_lost_reply_neither_doubles_nor_splits_a_note() {
        let (library, store, fake) = synced_library("notes-lost");
        let n = save_paper_note(&library, PAPER, None, "# Title\ntext", None).unwrap();
        fake.lock().unwrap().lose_replies = 4;
        assert!(sync_paper_notes(&library, &store, PAPER).unwrap().error.is_some());
        assert_eq!(notes_there(&fake), 1);
        // Edited before the next try, which finds the first one there.
        save_paper_note(&library, PAPER, Some(&n.id), "# Title\ntext, longer", None).unwrap();
        let r = sync_paper_notes(&library, &store, PAPER).unwrap();
        assert_eq!((r.waiting, r.kept_both, r.notes.len(), notes_there(&fake)), (0, 0, 1, 1), "{r:#?}");
        let key = r.notes[0].zotero_key.clone().unwrap();
        assert!(note_there(&fake, &key).contains("longer"));

        save_paper_note(&library, PAPER, Some(&n.id), "# Title\nonce more", None).unwrap();
        fake.lock().unwrap().lose_replies = 4;
        assert!(sync_paper_notes(&library, &store, PAPER).unwrap().error.is_some());
        let r = sync_paper_notes(&library, &store, PAPER).unwrap();
        assert_eq!((r.waiting, r.kept_both, r.notes.len(), notes_there(&fake)), (0, 0, 1, 1), "{r:#?}");

        // Made, the reply lost, and deleted before the next try.
        let gone = save_paper_note(&library, PAPER, None, "gone", None).unwrap();
        fake.lock().unwrap().lose_replies = 4;
        sync_paper_notes(&library, &store, PAPER).unwrap();
        delete_paper_note(&library, PAPER, &gone.id).unwrap();
        let r = sync_paper_notes(&library, &store, PAPER).unwrap();
        assert_eq!((r.waiting, r.notes.len(), notes_there(&fake)), (0, 1, 1));
    }

    #[test]
    fn a_note_keeps_its_own_lines() {
        let (library, store, fake) = synced_library("notes-lines");
        // Zotero's HTML has no empty lines, and none can be left out in it.
        let text = "# Title\ntext right below\n- one\n- two\nafter the list\n\n\n\nfar below\n## Next\n$$\nx = 1\n$$\nend";
        let n = send_note(&library, &store, None, text).unwrap();
        for _ in 0..3 {
            assert_eq!(sync_paper_notes(&library, &store, PAPER).unwrap().notes[0].markdown, text);
        }
        // A tag makes a new version there, but no new text.
        let writes = fake.lock().unwrap().writes;
        change_there(&fake, n.zotero_key.as_ref().unwrap(), json!({"tags": [{"tag": "x"}]}));
        assert_eq!(sync_paper_notes(&library, &store, PAPER).unwrap().notes[0].markdown, text);
        let more = format!("{text}\nmore");
        let r = send_note(&library, &store, Some(&n.id), &more).unwrap();
        assert_eq!((r.markdown, r.sync_state, notes_there(&fake)), (more, SyncState::Synced, 1));
        assert_eq!(fake.lock().unwrap().writes, writes + 1, "nothing is sent that did not change");
    }

    #[test]
    fn edits_made_while_a_note_is_sent_survive_it() {
        let (library, store, fake) = synced_library("notes-race");
        let n = save_paper_note(&library, PAPER, None, "a", None).unwrap();
        let lib = library.clone();
        let id = n.id.clone();
        let mut count = 0;
        fake.lock().unwrap().on_request = Some(Box::new(move |method, _| {
            if method != "GET" {
                count += 1;
                save_paper_note(&lib, PAPER, Some(&id), &format!("a{count}"), None).unwrap();
            }
        }));
        let r = sync_paper_notes(&library, &store, PAPER).unwrap();
        assert_eq!((r.notes[0].markdown.as_str(), r.waiting), ("a1", 1));
        let r = sync_paper_notes(&library, &store, PAPER).unwrap();
        assert_eq!((r.notes[0].markdown.as_str(), r.waiting), ("a2", 1));
        fake.lock().unwrap().on_request = None;
        let r = sync_paper_notes(&library, &store, PAPER).unwrap();
        assert_eq!((r.notes[0].markdown.as_str(), r.waiting, r.notes.len(), r.kept_both), ("a2", 0, 1, 0));
        assert!(note_there(&fake, r.notes[0].zotero_key.as_ref().unwrap()).contains("a2"));

        // Zotero's text came in while an older one was being edited: both are kept.
        let key = r.notes[0].zotero_key.clone().unwrap();
        change_there(&fake, &key, json!({"note": "<p>theirs</p>"}));
        sync_paper_notes(&library, &store, PAPER).unwrap();
        save_paper_note(&library, PAPER, Some(&n.id), "a3", Some("a2")).unwrap();
        save_paper_note(&library, PAPER, Some(&n.id), "a4", Some("a3")).unwrap();
        let r = sync_paper_notes(&library, &store, PAPER).unwrap();
        assert_eq!((r.notes.len(), notes_there(&fake)), (2, 2));
        assert!(note_there(&fake, &key).contains("theirs") && r.notes.iter().any(|x| x.id == n.id && x.markdown == "a4"));

        // Syncs from two windows at once.
        save_paper_note(&library, PAPER, None, "b", None).unwrap();
        let base = API_BASE.with(|b| b.borrow().clone());
        std::thread::scope(|s| {
            for _ in 0..3 {
                s.spawn(|| {
                    API_BASE.with(|b| *b.borrow_mut() = base.clone());
                    sync_paper_notes(&library, &store, PAPER).unwrap();
                });
            }
        });
        assert_eq!(notes_there(&fake), 3);
    }

    #[test]
    fn many_notes_and_a_broken_file_lose_nothing() {
        let (library, store, fake) = synced_library("notes-many");
        for i in 0..130 {
            let item = json!([{"itemType": "note", "parentItem": "ITEM0001", "note": format!("<p>n{i}</p>")}]);
            fake.lock().unwrap().handle("POST", "/users/1/items", &item.to_string());
        }
        for _ in 0..2 {
            assert_eq!(sync_paper_notes(&library, &store, PAPER).unwrap().notes.len(), 130);
        }
        let file = notes_path(&library, PAPER);
        std::fs::write(&file, b"[{\"id\":").unwrap();
        save_paper_note(&library, PAPER, None, "still works", None).unwrap();
        assert_eq!(sync_paper_notes(&library, &store, PAPER).unwrap().notes.len(), 131);
        let aside = std::fs::read_dir(library.root()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().contains("broken-")).count();
        assert_eq!(aside, 1);
    }

    #[test]
    fn a_lost_reply_neither_doubles_nor_revives_an_annotation() {
        let (library, store, fake) = synced_library("marks-lost");
        let one = add(&library, AnnotationType::Highlight, "We assemble features", "");
        fake.lock().unwrap().lose_replies = 4;
        assert!(sync_paper_annotations(&library, &store, PAPER).is_err());
        library.update_annotations(PAPER, |all| all[0].comment = "edited since".into()).unwrap();
        for _ in 0..2 {
            sync_paper_annotations(&library, &store, PAPER).unwrap();
        }
        let now = library.annotations(PAPER);
        assert_eq!((now.len(), now[0].sync_state, now[0].is(&one.id)), (1, SyncState::Synced, true), "{now:#?}");
        {
            let f = fake.lock().unwrap();
            assert_eq!((f.items.len(), f.items[0]["data"]["annotationComment"].as_str()), (1, Some("edited since")));
        }
        let two = add(&library, AnnotationType::Highlight, "from deeper layers", "");
        fake.lock().unwrap().lose_replies = 4;
        assert!(sync_paper_annotations(&library, &store, PAPER).is_err());
        library.update_annotations(PAPER, |all| all.iter_mut().find(|a| a.is(&two.id)).unwrap().sync_state = SyncState::PendingDelete).unwrap();
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!((library.annotations(PAPER).len(), fake.lock().unwrap().items.len()), (1, 1));
        // A single one is not even noticed.
        add(&library, AnnotationType::Highlight, "from deeper layers", "again");
        fake.lock().unwrap().lose_replies = 1;
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert!(library.annotations(PAPER).iter().all(|a| a.sync_state == SyncState::Synced));
        assert_eq!(fake.lock().unwrap().items.len(), 2);
    }

    #[test]
    fn sync_puts_highlights_where_the_text_is_even_with_broken_words() {
        let (library, store, fake) = synced_library("place");
        add(&library, AnnotationType::Highlight, "assemble features from deeper layers", "");
        let done = sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!((done.pushed, done.unplaced, done.failed), (1, 0, 0));
        let pos: Value =
            serde_json::from_str(fake.lock().unwrap().items[0]["data"]["annotationPosition"].as_str().unwrap()).unwrap();
        assert_eq!(pos["pageIndex"], 1);
        assert_eq!(pos["rects"][0][1], 400.0);
    }

    #[test]
    fn a_better_word_map_moves_only_the_marks_the_old_one_placed() {
        let (library, store, fake) = synced_library("remap");
        let right = library.pdf_map(PAPER).unwrap();
        let mut wrong = (*right).clone();
        wrong.version = 1;
        wrong.pages[1].words.iter_mut().for_each(|w| {
            w.r[0] += 60.0;
            w.r[2] += 60.0;
        });
        library.set_pdf_map(PAPER, &wrong).unwrap();
        assert!(library.pdf_map(PAPER).is_none() && library.has_old_pdf_map(PAPER));
        let place = |all: &mut Vec<Annotation>, id: &str, shift: f64| {
            let a = all.iter_mut().find(|a| a.id == id).unwrap();
            let mut at = pdfmap::find_text_position(&wrong, &a.text, None).unwrap().position;
            at.rects.iter_mut().flatten().for_each(|r| r[0] += shift);
            a.position = Some(at);
        };
        let ours = add(&library, AnnotationType::Highlight, "features from deeper layers", "");
        let theirs = add(&library, AnnotationType::Highlight, "We assemble features", "made in Zotero");
        library
            .update_annotations(PAPER, |all| {
                place(all, &ours.id, 0.0);
                place(all, &theirs.id, -7.0);
            })
            .unwrap();
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let kept = library.annotations(PAPER);
        let of = |text: &str| kept.iter().find(|a| a.text == text).unwrap().clone();
        let before = of("We assemble features").position;

        library.set_pdf_map(PAPER, &right).unwrap();
        let now = library.annotations(PAPER);
        let of = |text: &str| now.iter().find(|a| a.text == text).unwrap().clone();
        let moved = of("features from deeper layers");
        assert_eq!(moved.position, pdfmap::find_text_position(&right, &moved.text, None).map(|l| l.position));
        assert_eq!(moved.sync_state, SyncState::PendingUpdate);
        assert_eq!(of("We assemble features").position, before, "a mark made elsewhere stays");
        assert_eq!(sync_paper_annotations(&library, &store, PAPER).unwrap().pushed, 1);
        let sent = fake.lock().unwrap().items.iter().any(|i| {
            i["data"]["annotationPosition"].as_str().is_some_and(|p| serde_json::from_str::<AnnotationPosition>(p).ok() == moved.position)
        });
        assert!(sent, "the corrected place reaches Zotero");
    }

    #[test]
    fn sync_keeps_a_highlight_it_cannot_place_instead_of_marking_page_one() {
        let (library, store, fake) = synced_library("unplaced");
        add(&library, AnnotationType::Highlight, "이 문장은 원문에 없습니다", "");
        let done = sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!((done.pushed, done.unplaced), (0, 1));
        assert!(fake.lock().unwrap().items.is_empty());
        assert_eq!(library.annotations(PAPER).len(), 1);
    }

    #[test]
    fn sync_repairs_highlights_an_earlier_version_put_on_page_one() {
        let (library, store, fake) = synced_library("repair");
        let mut old = add(&library, AnnotationType::Highlight, "번역문에서 칠한 문장", "");
        old.position = Some(AnnotationPosition {
            page_index: 0,
            rects: Some(vec![[72.0, 700.0, 88.0, 716.0]]),
            paths: None,
            width: None,
            next_page_rects: None,
            font_size: None,
            rotation: None,
        });
        old.anchor = Some(TextAnchor { unit_id: 1, sentence_index: 0, start_offset: 0, end_offset: 5, context: None });
        library.update_annotations(PAPER, |all| *all = vec![old]).unwrap();
        // Uploaded with the bad position, as the earlier version did.
        {
            let ann = &library.annotations(PAPER)[0];
            let mut f = fake.lock().unwrap();
            let body = Value::Array(vec![annotations::to_zotero_create_payload(ann, "ATTA0001")]).to_string();
            f.handle("POST", "/users/1/items", &body);
        }
        library
            .update_annotations(PAPER, |all| {
                all[0].id = "NEW00001".into();
                all[0].zotero_key = Some("NEW00001".into());
                all[0].zotero_version = Some(1);
                all[0].sync_state = SyncState::Synced;
            })
            .unwrap();
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let f = fake.lock().unwrap();
        assert_eq!(f.items.len(), 1);
        assert!(f.items[0]["data"]["annotationPosition"].as_str().unwrap().contains("\"pageIndex\":1"));
        assert_eq!(f.items[0]["data"]["annotationPageLabel"], "2");
        assert_eq!(library.annotations(PAPER)[0].position.as_ref().unwrap().page_index, 1);
    }

    /// Changes an annotation here, as the app does.
    fn edit(library: &Library, id: &str, patch: Value) {
        library
            .update_annotations(PAPER, |all| {
                let a = all.iter_mut().find(|a| a.is(id)).unwrap();
                annotations::apply_update(a, serde_json::from_value(patch).unwrap(), None);
            })
            .unwrap();
    }

    #[test]
    fn edits_on_both_sides_of_one_annotation_are_both_kept() {
        let (library, store, fake) = synced_library("both");
        let a = add(&library, AnnotationType::Highlight, "We assemble features", "first");
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let key = library.annotations(PAPER)[0].id.clone();
        // The comment and a tag there, the colour and another tag here.
        change_there(&fake, &key, json!({"annotationComment": "first, and more from the iPad", "tags": [{"tag": "ipad"}]}));
        edit(&library, &a.id, json!({"color": "#ff6666", "tags": ["mac"]}));
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let there = fake.lock().unwrap().items.iter().find(|i| i["key"] == key).unwrap()["data"].clone();
        assert_eq!((there["annotationComment"].as_str(), there["annotationColor"].as_str()), (Some("first, and more from the iPad"), Some("#ff6666")));
        let mut tags: Vec<_> = there["tags"].as_array().unwrap().iter().map(|t| t["tag"].as_str().unwrap().to_string()).collect();
        tags.sort();
        assert_eq!(tags, ["ipad", "mac"]);
        let here = library.annotations(PAPER).remove(0);
        assert_eq!((here.comment.as_str(), here.color.as_str(), here.sync_state), ("first, and more from the iPad", "#ff6666", SyncState::Synced));
    }

    #[test]
    fn two_comments_on_one_annotation_are_both_kept() {
        let (library, store, fake) = synced_library("comments");
        let a = add(&library, AnnotationType::Highlight, "We assemble features", "");
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let key = library.annotations(PAPER)[0].id.clone();
        change_there(&fake, &key, json!({"annotationComment": "from the iPad"}));
        edit(&library, &a.id, json!({"comment": "from the Mac"}));
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let here = library.annotations(PAPER).remove(0);
        assert!(here.comment.contains("from the iPad") && here.comment.contains("from the Mac"), "{}", here.comment);
        assert_eq!(fake.lock().unwrap().items[0]["data"]["annotationComment"], here.comment);
        // And no more of them the next time.
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!(library.annotations(PAPER)[0].comment, here.comment);
    }

    #[test]
    fn one_deleted_here_but_written_on_there_comes_back() {
        let (library, store, fake) = synced_library("delete-edit");
        for text in ["We assemble features", "from deeper layers"] {
            add(&library, AnnotationType::Highlight, text, "");
        }
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let keys: Vec<String> = library.annotations(PAPER).into_iter().map(|a| a.id).collect();
        change_there(&fake, &keys[0], json!({"annotationComment": "an hour of thought"}));
        library.update_annotations(PAPER, |all| all.iter_mut().for_each(|a| a.delete())).unwrap();
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let here = library.annotations(PAPER);
        assert_eq!(here.iter().map(|a| a.comment.as_str()).collect::<Vec<_>>(), ["an hour of thought"]);
        assert_eq!(fake.lock().unwrap().items.len(), 1);
    }

    #[test]
    fn marks_not_sent_yet_outlive_their_paper_here() {
        let (library, _store, _fake) = synced_library("removed");
        add(&library, AnnotationType::Highlight, "We assemble features", "not sent yet");
        library.remove(PAPER).unwrap();
        assert_eq!(library.annotations(PAPER).len(), 1);
    }

    #[test]
    fn a_busy_moment_of_zotero_passes_unnoticed() {
        let (library, store, fake) = synced_library("busy");
        for (i, text) in ["We assemble", "features from", "deeper layers"].into_iter().enumerate() {
            add(&library, AnnotationType::Highlight, text, &format!("{i}"));
        }
        fake.lock().unwrap().stumble = vec![429, 503, 0];
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert!(library.annotations(PAPER).iter().all(|a| a.sync_state == SyncState::Synced));
        assert_eq!(fake.lock().unwrap().items.len(), 3);
    }

    #[test]
    fn what_can_not_be_sent_does_not_wait_forever() {
        let (library, store, _fake) = synced_library("nowhere");
        add(&library, AnnotationType::Highlight, "words that are nowhere in this PDF at all", "");
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let r = sync_pending(&library, &store, true).unwrap();
        assert_eq!((r.waiting, r.problems.len(), r.problems[0].reason.as_str()), (0, 1, NOT_IN_PDF));
    }

    /// Numbers that look random and are the same every time.
    struct Dice(u64);
    impl Dice {
        fn roll(&mut self, sides: usize) -> usize {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (self.0 >> 33) as usize % sides
        }
    }

    /// The rounds to play: these few, or `MESS=100..200`.
    fn rounds(usual: u64) -> std::ops::Range<u64> {
        let asked = std::env::var("MESS").ok().and_then(|r| Some((r.split_once("..")?.0.parse().ok()?, r.split_once("..")?.1.parse().ok()?)));
        asked.map_or(0..usual, |(a, b)| a..b)
    }

    /// What goes wrong during the next sync.
    fn trouble(dice: &mut Dice, fake: &Arc<Mutex<FakeZotero>>) {
        let mut f = fake.lock().unwrap();
        f.stumble = (0..dice.roll(6)).map(|_| [0, 429, 500, 503, 502, 409][dice.roll(6)]).collect();
        f.lose_replies = [0, 0, 1, 2, 5][dice.roll(5)];
    }

    fn calm(fake: &Arc<Mutex<FakeZotero>>) {
        let mut f = fake.lock().unwrap();
        f.stumble.clear();
        f.lose_replies = 0;
    }

    /// Whatever is done on either side and whenever the connection breaks: in the end both have the same, and nothing that
    /// was written is missing.
    #[test]
    fn annotations_come_through_any_mess() {
        for seed in rounds(20) {
            let (library, store, fake) = synced_library(&format!("mess-{seed}"));
            fake.lock().unwrap().versioned = true;
            let mut dice = Dice(seed * 7919 + 1);
            let colors = ["#ff6666", "#5fb236", "#2ea8e5", "#a28ae5"];
            // What was written, and in which annotation: it is named by the first word it was given.
            let (mut words, mut thrown_away): (Vec<(String, String)>, HashSet<String>) = (Vec::new(), HashSet::new());
            let name = |comment: &str| comment.split_whitespace().next().unwrap_or_default().to_string();
            for step in 0..40 {
                let here = load(&library);
                let there: Vec<(String, String)> = fake.lock().unwrap().items.iter().map(|i| (i["key"].as_str().unwrap().to_string(), i["data"]["annotationComment"].as_str().unwrap().to_string())).collect();
                let word = format!("w{step}");
                match dice.roll(10) {
                    0 | 1 => {
                        let text = ["We assemble features", "from deeper layers", "features from"][dice.roll(3)];
                        add(&library, AnnotationType::Highlight, text, &format!("n{step}"));
                        words.push((format!("n{step}"), format!("n{step}")));
                    }
                    2 | 3 if !here.is_empty() => {
                        let a = &here[dice.roll(here.len())];
                        edit(&library, &a.id, json!({"comment": format!("{} {word}", a.comment)}));
                        words.push((name(&a.comment), word));
                    }
                    4 if !here.is_empty() => {
                        let a = &here[dice.roll(here.len())];
                        edit(&library, &a.id, json!({"color": colors[dice.roll(4)], "tags": [word]}));
                    }
                    5 if !here.is_empty() => {
                        let a = &here[dice.roll(here.len())];
                        thrown_away.insert(name(&a.comment));
                        library.update_annotations(PAPER, |all| all.iter_mut().filter(|x| x.id == a.id).for_each(|x| x.delete())).unwrap();
                    }
                    6 | 7 if !there.is_empty() => {
                        let (key, comment) = &there[dice.roll(there.len())];
                        change_there(&fake, key, json!({"annotationComment": format!("{comment} {word}")}));
                        words.push((name(comment), word));
                    }
                    8 if !there.is_empty() => {
                        let (key, _) = &there[dice.roll(there.len())];
                        change_there(&fake, key, json!({"annotationColor": colors[dice.roll(4)], "tags": [{"tag": word}]}));
                    }
                    9 if !there.is_empty() && dice.roll(2) == 0 => {
                        let (key, comment) = &there[dice.roll(there.len())];
                        thrown_away.insert(name(comment));
                        let mut f = fake.lock().unwrap();
                        f.version += 1;
                        f.items.retain(|i| i["key"] != key.as_str());
                    }
                    _ => {}
                }
                if dice.roll(3) == 0 {
                    trouble(&mut dice, &fake);
                    let _ = sync_paper_annotations(&library, &store, PAPER);
                    calm(&fake);
                }
            }
            for _ in 0..3 {
                sync_paper_annotations(&library, &store, PAPER).unwrap();
            }
            let here = library.annotations(PAPER);
            assert!(here.iter().all(|a| a.sync_state == SyncState::Synced && a.base.is_none()), "{seed}: {here:#?}");
            let tags = |mut t: Vec<String>| {
                t.sort();
                t
            };
            let mut ours: Vec<_> = here.iter().map(|a| (a.zotero_key.clone().unwrap(), a.comment.clone(), a.color.clone(), tags(a.tags.clone()))).collect();
            let text = |v: &Value| v.as_str().unwrap().to_string();
            let mut theirs: Vec<_> = fake.lock().unwrap().items.iter().map(|i| {
                let d = &i["data"];
                (text(&i["key"]), text(&d["annotationComment"]), text(&d["annotationColor"]), tags(d["tags"].as_array().unwrap().iter().map(|t| text(&t["tag"])).collect()))
            }).collect();
            ours.sort();
            theirs.sort();
            assert_eq!(ours, theirs, "{seed}");
            for (of, word) in words.iter().filter(|(of, _)| !thrown_away.contains(of)) {
                let with: Vec<_> = ours.iter().filter(|a| a.1.split_whitespace().any(|w| w == word)).collect();
                assert_eq!(with.len(), 1, "{seed}: {word} of {of} in {ours:#?}");
            }
            // And then there is nothing more to do: one question, no change.
            let count = || {
                let f = fake.lock().unwrap();
                (f.requests, f.version)
            };
            let before = count();
            sync_paper_annotations(&library, &store, PAPER).unwrap();
            assert_eq!(count(), (before.0 + 1, before.1), "{seed}");
        }
    }

    /// The annotations that are shown.
    fn load(library: &Library) -> Vec<Annotation> {
        library.annotations(PAPER).into_iter().filter(|a| a.sync_state != SyncState::PendingDelete).collect()
    }

    #[test]
    fn notes_come_through_any_mess() {
        for seed in rounds(20) {
            let (library, store, fake) = synced_library(&format!("note-mess-{seed}"));
            let mut dice = Dice(seed * 104729 + 3);
            let (mut words, mut thrown_away): (Vec<(String, String)>, HashSet<String>) = (Vec::new(), HashSet::new());
            let name = |text: &str| text.split_whitespace().next().unwrap_or_default().to_string();
            let plain = |html: &Value| zotero_html_to_markdown(html.as_str().unwrap());
            let mut log = Vec::new();
            for step in 0..30 {
                let here = load_local_notes(&library, PAPER);
                let there: Vec<(String, String)> = fake.lock().unwrap().items.iter().filter(|i| i["data"]["deleted"] != 1).map(|i| (i["key"].as_str().unwrap().to_string(), plain(&i["data"]["note"]))).collect();
                let word = format!("w{step}");
                match dice.roll(8) {
                    0 | 1 => {
                        save_paper_note(&library, PAPER, None, &format!("n{step}"), None).unwrap();
                        log.push(format!("here +n{step}"));
                        words.push((format!("n{step}"), format!("n{step}")));
                    }
                    2 | 3 if !here.is_empty() => {
                        let n = &here[dice.roll(here.len())];
                        save_paper_note(&library, PAPER, Some(&n.id), &format!("{} {word}", n.markdown), Some(&n.markdown)).unwrap();
                        log.push(format!("here {} +{word}", n.markdown));
                        words.push((name(&n.markdown), word));
                    }
                    4 if !here.is_empty() => {
                        let n = &here[dice.roll(here.len())];
                        log.push(format!("here -{}", n.markdown));
                        thrown_away.insert(name(&n.markdown));
                        delete_paper_note(&library, PAPER, &n.id).unwrap();
                    }
                    5 | 6 if !there.is_empty() => {
                        let (key, text) = &there[dice.roll(there.len())];
                        change_there(&fake, key, json!({"note": format!("<p>{text} {word}</p>")}));
                        log.push(format!("there {text} +{word}"));
                        words.push((name(text), word));
                    }
                    7 if !there.is_empty() => {
                        let (key, text) = &there[dice.roll(there.len())];
                        log.push(format!("there -{text}"));
                        thrown_away.insert(name(text));
                        change_there(&fake, key, json!({"deleted": 1}));
                    }
                    _ => {}
                }
                if dice.roll(3) == 0 {
                    trouble(&mut dice, &fake);
                    log.push(format!("sync, trouble {:?}", Some(fake.lock().unwrap()).map(|f| (f.stumble.clone(), f.lose_replies))));
                    let _ = sync_paper_notes(&library, &store, PAPER);
                    calm(&fake);
                }
            }
            for _ in 0..3 {
                sync_paper_notes(&library, &store, PAPER).unwrap();
            }
            let here = read_notes(&library, PAPER);
            assert!(here.iter().all(|n| n.sync_state == SyncState::Synced), "{seed}: {here:#?}");
            let mut ours: Vec<_> = here.iter().map(|n| (n.zotero_key.clone().unwrap(), n.markdown.trim().to_string())).collect();
            let mut theirs: Vec<_> = fake.lock().unwrap().items.iter().filter(|i| i["data"]["deleted"] != 1).map(|i| (i["key"].as_str().unwrap().to_string(), plain(&i["data"]["note"]).trim().to_string())).collect();
            ours.sort();
            theirs.sort();
            assert_eq!(ours, theirs, "{seed}");
            for (of, word) in words.iter().filter(|(of, _)| !thrown_away.contains(of)) {
                assert!(ours.iter().any(|n| n.1.split_whitespace().any(|w| w == word)), "{seed}: {word} of {of} in {ours:?}\n{log:#?}");
            }
        }
    }

    fn paper(key: &str, version: u64, more: Value) -> Value {
        let mut data = json!({"key": key, "itemType": "preprint", "title": key, "shortTitle": "", "date": "2024-03-15", "DOI": "", "url": "", "tags": [], "collections": []});
        for (k, v) in more.as_object().unwrap() {
            data[k] = v.clone();
        }
        json!({"key": key, "version": version, "data": data})
    }

    #[test]
    fn an_edited_item_keeps_what_was_changed_in_zotero() {
        let (library, store, fake) = synced_library("item-edit");
        {
            let mut f = fake.lock().unwrap();
            f.version = 9;
            f.items.push(paper("PAPER001", 9, json!({"tags": [{"tag": "auto", "type": 1}, {"tag": "old"}, {"tag": "theirs"}], "collections": ["COLL0001", "COLL0002"]})));
        }
        let was = json!({"title": "PAPER001", "shortTitle": "", "year": "2024", "doi": "", "url": "", "tags": ["auto", "old"], "collections": ["COLL0001"]});
        let save = |edit: Value, was: Value| {
            let mut all = was.clone();
            for (k, v) in edit.as_object().unwrap() {
                all[k] = v.clone();
            }
            all["was"] = was;
            all["expectedVersion"] = 3.into();
            update_item(&library, &store, "PAPER001", serde_json::from_value(all).unwrap())
        };
        let data = || fake.lock().unwrap().items[0]["data"].clone();
        // Another version alone is no conflict. The tags and collections of both sides are there, and the date is whole.
        let now = save(json!({"shortTitle": "P1", "tags": ["auto", "mine"], "collections": ["COLL0001", "COLL0003"]}), was.clone()).unwrap();
        assert_eq!((now.short_title.as_str(), now.tags.join(" "), now.collections.join(" ")), ("P1", "auto theirs mine".into(), "COLL0001 COLL0002 COLL0003".into()));
        assert_eq!((data()["date"].as_str(), &data()["tags"][0]), (Some("2024-03-15"), &json!({"tag": "auto", "type": 1})));
        // The same again changes nothing, so that an edit can be sent twice.
        let writes = fake.lock().unwrap().writes;
        save(json!({"shortTitle": "P1", "tags": ["auto", "mine"], "collections": ["COLL0001", "COLL0003"]}), was.clone()).unwrap();
        assert_eq!(fake.lock().unwrap().writes, writes);
        // The same field changed to something else on both sides is one, until the reader chooses.
        change_there(&fake, "PAPER001", json!({"title": "Theirs"}));
        let e = save(json!({"title": "Ours"}), was.clone()).unwrap_err();
        assert!(e.starts_with("CONFLICT::{") && e.contains("Theirs"), "{e}");
        let edit = serde_json::from_value(json!({"title": "Ours", "year": "2025", "was": was, "force": true})).unwrap();
        let now = update_item(&library, &store, "PAPER001", edit).unwrap();
        assert_eq!((now.title.as_str(), now.year.as_str(), data()["date"].as_str()), ("Ours", "2025", Some("2025")));
        // A change that arrives while this one is on its way is not overwritten, and a lost reply is not an error.
        let other = fake.clone();
        let mut once = false;
        fake.lock().unwrap().on_request = Some(Box::new(move |method, _| {
            if method == "PATCH" && !std::mem::replace(&mut once, true) {
                change_there(&other, "PAPER001", json!({"url": "https://example.org"}));
            }
        }));
        fake.lock().unwrap().lose_replies = 1;
        let edit = serde_json::from_value(json!({"shortTitle": "P2", "was": {"shortTitle": "P1"}})).unwrap();
        let now = update_item(&library, &store, "PAPER001", edit).unwrap();
        assert_eq!((now.short_title.as_str(), now.url.as_str()), ("P2", "https://example.org"));
    }

    #[test]
    fn many_items_change_although_one_does_not() {
        let (library, store, fake) = synced_library("many");
        {
            let mut f = fake.lock().unwrap();
            f.version = 200;
            f.items = (0..120).map(|n| paper(&format!("PAPER{n:03}"), n + 1, json!({"tags": [{"tag": "auto", "type": 1}]}))).collect();
        }
        let keys: Vec<String> = (0..121).map(|n| format!("PAPER{n:03}")).collect();
        // One is changed in Zotero between reading and writing, and the connection is bad.
        let other = fake.clone();
        let mut once = false;
        fake.lock().unwrap().on_request = Some(Box::new(move |method, _| {
            if method == "POST" && !std::mem::replace(&mut once, true) {
                change_there(&other, "PAPER007", json!({"title": "Edited"}));
                other.lock().unwrap().lose_replies = 1;
            }
        }));
        let input = BatchModifyInput { item_keys: keys.clone(), add_collection: Some("COLL0001".into()), add_tags: vec!["new".into()], ..Default::default() };
        let all = batch_modify_items(&store, input).unwrap();
        assert!(all.len() == 120 && all.iter().all(|i| i.tags == ["auto", "new"] && i.collections == ["COLL0001"]));
        {
            let f = fake.lock().unwrap();
            assert!(f.items.iter().all(|i| i["data"]["tags"] == json!([{"tag": "auto", "type": 1}, {"tag": "new"}]) && i["data"]["collections"] == json!(["COLL0001"])));
            assert!(f.items.iter().any(|i| i["data"]["title"] == "Edited"));
        }
        // To the trash and out of it, and then for good.
        assert_eq!(batch_delete_items(&library, &store, keys).unwrap(), 121);
        assert!(fake.lock().unwrap().items.iter().all(|i| i["data"]["deleted"] == 1));
        restore_item(&store, "PAPER007").unwrap();
        delete_item_permanently(&library, &store, "PAPER001").unwrap();
        delete_item_permanently(&library, &store, "PAPER001").unwrap();
        fake.lock().unwrap().items.retain(|i| i["key"].as_str().unwrap() < "PAPER045");
        fake.lock().unwrap().stumble = vec![503, 0];
        assert_eq!(empty_trash(&library, &store).unwrap(), 43);
        assert_eq!(fake.lock().unwrap().items.len(), 1);
    }

    #[test]
    fn collections_are_made_once_and_go_as_a_whole() {
        let (library, store, fake) = synced_library("collections");
        store.save_settings(&Settings { user_id: "78".into(), ..store.settings() }).unwrap();
        fake.lock().unwrap().lose_replies = 1;
        let top = create_collection(&store, "Top", None, None).unwrap();
        let sub = create_collection(&store, "Sub", Some(&top.key), None).unwrap();
        fake.lock().unwrap().lose_replies = 1;
        assert_eq!(rename_collection(&store, &sub.key, "Below").unwrap().parent_collection, Some(top.key.clone()));
        let names: Vec<_> = list_collections(&store).unwrap().into_iter().map(|c| c.name).collect();
        assert_eq!(names, ["Below", "Top"]);
        {
            let mut f = fake.lock().unwrap();
            f.items.push(paper("PAPER001", 1, json!({"collections": [sub.key]})));
            f.items.push(paper("PAPER002", 1, json!({})));
        }
        // When it can't be told what is in it, nothing goes.
        invalidate_api_cache();
        fake.lock().unwrap().down = true;
        assert!(delete_collection(&library, &store, &top.key, true).is_err());
        fake.lock().unwrap().down = false;
        let done = delete_collection(&library, &store, &top.key, true).unwrap();
        assert_eq!((done.deleted_collections, done.deleted_items), (vec![sub.key, top.key], vec!["zotero-paper001".to_string()]));
        let f = fake.lock().unwrap();
        assert_eq!(f.items.iter().map(|i| (i["key"].as_str().unwrap(), i["data"]["deleted"] == 1)).collect::<Vec<_>>(), [("PAPER001", true), ("PAPER002", false)]);
    }

    /// The list of a library that is being changed is read again instead of being taken for whole.
    #[test]
    fn a_list_that_is_cut_short_deletes_nothing() {
        let (library, store, fake) = synced_library("cut");
        let marks: Vec<Value> = (0..130).map(|n| json!({"key": format!("MARK{n:04}"), "version": 1, "data": {"key": format!("MARK{n:04}"), "itemType": "annotation", "annotationType": "note", "annotationComment": format!("{n}"), "annotationColor": "#ffd400", "annotationPosition": r#"{"pageIndex":0,"rects":[[10,10,20,20]]}"#, "annotationSortIndex": "00000|000000|00000", "parentItem": "ATTA0001", "tags": []}})).collect();
        {
            let mut f = fake.lock().unwrap();
            f.version = 5;
            f.items = marks;
        }
        assert_eq!(sync_paper_annotations(&library, &store, PAPER).unwrap().annotations.len(), 130);
        // Another program deletes one after the first page was read: what moved up must not be missed.
        let other = fake.clone();
        let mut once = false;
        fake.lock().unwrap().on_request = Some(Box::new(move |_, path| {
            if path.ends_with("start=100") && !std::mem::replace(&mut once, true) {
                let mut f = other.lock().unwrap();
                f.version += 1;
                f.items.remove(3);
            }
        }));
        let r = sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!((r.annotations.len(), r.deleted), (129, 1));
    }

    #[test]
    fn edits_made_while_a_sync_runs_survive_it() {
        let (library, store, fake) = synced_library("race");
        let first = add(&library, AnnotationType::Highlight, "We assemble features", "");
        let doomed = add(&library, AnnotationType::Highlight, "from deeper layers", "");
        let lib = library.clone();
        let mut acted = false;
        fake.lock().unwrap().on_request = Some(Box::new(move |method, _| {
            if method != "POST" || std::mem::replace(&mut acted, true) {
                return;
            }
            // While the first upload is on its way: a new note, an edit and a delete.
            add(&lib, AnnotationType::Note, "", "written during the sync");
            lib.update_annotations(PAPER, |all| {
                all.iter_mut().find(|a| a.is(&first.id)).unwrap().comment = "edited".into();
                all.retain(|a| !a.is(&doomed.id));
            })
            .unwrap();
        }));
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let now = library.annotations(PAPER);
        assert!(now.iter().any(|a| a.comment == "written during the sync"), "{now:#?}");
        assert!(now.iter().any(|a| a.comment == "edited" && a.sync_state == SyncState::PendingUpdate));

        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let mut comments: Vec<String> = library.annotations(PAPER).into_iter().map(|a| a.comment).collect();
        comments.sort();
        assert_eq!(comments, ["edited", "written during the sync"]);
        assert!(library.annotations(PAPER).iter().all(|a| a.sync_state == SyncState::Synced));
        assert_eq!(fake.lock().unwrap().items.len(), 2, "the deleted one is gone from Zotero too");
    }

    #[test]
    fn one_refused_annotation_does_not_hold_up_or_duplicate_the_others() {
        let (library, store, fake) = synced_library("refused");
        fake.lock().unwrap().refuse = Some("text");
        add(&library, AnnotationType::Highlight, "We assemble features", "");
        add(&library, AnnotationType::Text, "", "refused");
        add(&library, AnnotationType::Note, "", "a sticky note");
        for _ in 0..2 {
            let done = sync_paper_annotations(&library, &store, PAPER).unwrap();
            assert_eq!(done.failed, 1);
            assert!(done.error.is_some());
        }
        assert_eq!(fake.lock().unwrap().items.len(), 2);
        assert_eq!(library.annotations(PAPER).len(), 3);
    }

    #[test]
    fn text_boxes_and_areas_go_to_zotero_and_back() {
        let (library, store, fake) = synced_library("boxes");
        let put = |kind: AnnotationType, comment: &str, position: Value| {
            let input: CreateAnnotationInput = serde_json::from_value(json!({
                "annotationType": kind, "color": "#ff6666", "comment": comment, "position": position, "pageLabel": "1"
            }))
            .unwrap();
            let ann = create_local(input, library.zotero_link(PAPER).as_ref(), library.pdf_map(PAPER).as_deref());
            library.update_annotations(PAPER, |all| all.push(ann.clone())).unwrap();
            ann
        };
        let text = put(AnnotationType::Text, "why?", json!({"pageIndex": 0, "rects": [[100.0, 500.0, 140.0, 517.0]], "fontSize": 18.0, "rotation": 0.0}));
        let area = put(AnnotationType::Image, "the main result", json!({"pageIndex": 0, "rects": [[72.0, 300.0, 300.0, 420.0]]}));
        let done = sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!((done.pushed, done.failed), (2, 0), "{:?}", done.error);
        let sent = |fake: &Arc<Mutex<FakeZotero>>, kind: &str| -> (Value, Value) {
            let f = fake.lock().unwrap();
            let d = f.items.iter().map(|i| &i["data"]).find(|d| d["annotationType"] == kind).unwrap().clone();
            let p = serde_json::from_str(d["annotationPosition"].as_str().unwrap()).unwrap();
            (d, p)
        };
        let (d, p) = sent(&fake, "text");
        assert_eq!((d["annotationComment"].as_str(), d.get("annotationText")), (Some("why?"), None));
        assert_eq!(p, json!({"pageIndex": 0, "rects": [[100.0, 500.0, 140.0, 517.0]], "fontSize": 18.0, "rotation": 0.0}));
        let (d, p) = sent(&fake, "image");
        assert_eq!((d["annotationComment"].as_str(), d.get("annotationText")), (Some("the main result"), None));
        assert_eq!(p, json!({"pageIndex": 0, "rects": [[72.0, 300.0, 300.0, 420.0]]}));

        // Dragged elsewhere here, and once more while that is on its way.
        let drag = |lib: &Library, id: &str, y: f64| {
            lib.update_annotations(PAPER, |all| {
                let a = all.iter_mut().find(|a| a.is(id)).unwrap();
                let mut to = a.position.clone().unwrap();
                to.rects = Some(vec![[72.0, y, 300.0, y + 120.0]]);
                let patch = serde_json::from_value(json!({ "position": to })).unwrap();
                crate::annotations::apply_update(a, patch, None);
            })
            .unwrap();
        };
        drag(&library, &area.id, 200.0);
        let (lib, id) = (library.clone(), area.id.clone());
        let mut acted = false;
        fake.lock().unwrap().on_request = Some(Box::new(move |method, _| {
            if method == "PATCH" && !std::mem::replace(&mut acted, true) {
                drag(&lib, &id, 100.0);
            }
        }));
        let at = |a: &Annotation| library.annotations(PAPER).into_iter().find(|x| x.is(&a.id)).unwrap();
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!(sent(&fake, "image").1["rects"][0][1], 200.0);
        assert_eq!((at(&area).sync_state, at(&area).position.unwrap().rects.unwrap()[0][1]), (SyncState::PendingUpdate, 100.0));
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!(sent(&fake, "image").1["rects"][0][1], 100.0);
        assert_eq!((at(&area).sync_state, at(&area).moved), (SyncState::Synced, false));

        // Made larger and turned in Zotero.
        {
            let mut f = fake.lock().unwrap();
            f.version += 1;
            let v = f.version;
            let item = f.items.iter_mut().find(|i| i["data"]["annotationType"] == "text").unwrap();
            item["version"] = v.into();
            item["data"]["annotationPosition"] = r#"{"pageIndex":0,"fontSize":24,"rotation":90,"rects":[[100,480,160,510]]}"#.into();
        }
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        let now = at(&text).position.unwrap();
        assert_eq!((now.font_size, now.rotation), (Some(24.0), Some(90.0)));
    }

    #[test]
    fn an_edit_to_an_annotation_deleted_in_zotero_is_uploaded_again() {
        let (library, store, fake) = synced_library("gone");
        let ann = add(&library, AnnotationType::Highlight, "We assemble features", "");
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        fake.lock().unwrap().items.clear();
        library
            .update_annotations(PAPER, |all| {
                // Found by the id it had before the upload.
                let a = all.iter_mut().find(|a| a.is(&ann.id)).unwrap();
                a.comment = "still wanted".into();
                a.sync_state = SyncState::PendingUpdate;
            })
            .unwrap();
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!(fake.lock().unwrap().items[0]["data"]["annotationComment"], "still wanted");
        assert!(sync_pending(&library, &store, true).unwrap().annotations.is_empty());
    }

    /// A one-page PDF with this line of text, `down` points below the top margin.
    fn line_pdf(line: &str, down: usize) -> Vec<u8> {
        let text = format!("BT /F1 12 Tf 72 {} Td ({line}) Tj ET", 700 - down);
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".into(),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
            format!("<< /Length {} >>\nstream\n{text}\nendstream", text.len()),
        ];
        let (mut out, mut at) = (b"%PDF-1.4\n".to_vec(), Vec::new());
        for (i, o) in objects.iter().enumerate() {
            at.push(out.len());
            out.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).bytes());
        }
        let xref = out.len();
        out.extend(format!("xref\n0 {}\n0000000000 65535 f \n", at.len() + 1).bytes());
        at.iter().for_each(|a| out.extend(format!("{a:010} 00000 n \n").bytes()));
        out.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", at.len() + 1).bytes());
        out
    }

    const LINE: &str = "We assemble features from deeper layers.";

    /// The paper's Zotero item with these PDFs, each on this computer and `down` points lower.
    fn with_pdfs(name: &str, pdfs: &[(&str, usize)]) -> (Arc<Library>, Store, Arc<Mutex<FakeZotero>>) {
        let (library, store, fake) = synced_library(name);
        let zotero = library.root().join("zotero");
        for (key, down) in pdfs {
            let dir = zotero.join("storage").join(key);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("paper.pdf"), line_pdf(LINE, *down)).unwrap();
            fake.lock().unwrap().items.push(json!({"key": key, "version": 1, "data": {
                "key": key, "itemType": "attachment", "parentItem": "ITEM0001", "linkMode": "imported_file",
                "contentType": "application/pdf", "filename": "paper.pdf"
            }}));
        }
        store.save_settings(&Settings { user_id: "1".into(), local_dir: zotero.to_string_lossy().into(), ..Settings::default() }).unwrap();
        let first = zotero.join("storage").join(pdfs[0].0).join("paper.pdf");
        library.set_pdf_map(PAPER, &pdfmap::from_pdf_bytes(&std::fs::read(first).unwrap()).unwrap()).unwrap();
        (library, store, fake)
    }

    /// Marks `text` on one of the PDFs, in Zotero itself.
    fn mark_in_zotero(library: &Library, fake: &Arc<Mutex<FakeZotero>>, on: &str, key: &str, text: &str) -> AnnotationPosition {
        let pdf = std::fs::read(library.root().join("zotero/storage").join(on).join("paper.pdf")).unwrap();
        let at = pdfmap::find_text_position(&pdfmap::from_pdf_bytes(&pdf).unwrap(), text, None).unwrap();
        fake.lock().unwrap().items.push(json!({"key": key, "version": 5, "data": {
            "key": key, "itemType": "annotation", "parentItem": on, "annotationType": "highlight", "annotationText": text,
            "annotationColor": "#ffd400", "annotationSortIndex": at.sort_index, "annotationPageLabel": "1",
            "annotationPosition": serde_json::to_string(&at.position).unwrap()
        }}));
        at.position
    }

    fn linked_to(library: &Library) -> String {
        library.zotero_link(PAPER).unwrap().attachment_key
    }

    /// An item of Zotero that isn't in the library yet, with its PDF on this computer.
    fn new_item(library: &Library, pdf: &[u8]) {
        let dir = library.root().join("zotero/storage/ATTA0009");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("paper.pdf"), pdf).unwrap();
    }

    #[test]
    fn an_opened_paper_becomes_its_zotero_copy_with_all_that_was_made_on_it() {
        use crate::{lang::Lang, translate::Mode};
        let (library, store, fake) = with_pdfs("move", &[("ATTA0001", 0)]);
        let mut doc = library.doc(PAPER).unwrap().as_ref().clone();
        doc.id = "arxiv-2612.00001v2".into();
        library.save(&doc).unwrap();
        library.set_read(&doc.id, true).unwrap();
        library.set_translations(&doc.id, Mode::Plain, Lang::Ko, &HashMap::from([(1, vec!["특징을 모은다.".to_string()])])).unwrap();
        let input = CreateAnnotationInput {
            annotation_type: AnnotationType::Highlight,
            color: "#ffd400".into(),
            text: "assemble features".into(),
            comment: "mine".into(),
            tags: vec![],
            anchor: None,
            page_hint: None,
            position: None,
            page_label: None,
        };
        let mark = create_local(input, None, library.pdf_map(PAPER).as_deref());
        library.update_annotations(&doc.id, |all| { all.push(mark.clone()); true }).unwrap();
        std::fs::write(library.root().join(format!("{}.notes.json", doc.id)), r#"[{"id":"n1","markdown":"my note","dateModified":"2026-12-28"}]"#).unwrap();

        assert_eq!(library.arxiv_copies("2612.00001"), [doc.id.clone()]);
        assert!(!library.move_paper(&doc.id, "zotero-notheree"), "nothing goes while its Zotero copy is not here");
        assert!(library.meta(&doc.id).is_some());
        assert!(!library.move_paper(PAPER, &doc.id), "a Zotero paper is never moved out");

        assert!(library.move_paper(&doc.id, PAPER));
        assert!(library.meta(&doc.id).is_none() && library.annotations(&doc.id).is_empty());
        // A note still being written under the old ID is saved with the paper.
        assert_eq!((library.current_id(&doc.id).as_str(), library.current_id(PAPER).as_str()), (PAPER, PAPER));
        assert!(library.meta(PAPER).unwrap().read);
        assert_eq!(library.translations(PAPER, Mode::Plain, Lang::Ko)[&1], ["특징을 모은다."]);
        assert_eq!(read_notes(&library, PAPER)[0].markdown, "my note");
        let left = std::fs::read_dir(library.root()).unwrap().flatten().filter(|f| f.file_name().to_string_lossy().starts_with("arxiv-")).count();
        assert_eq!(left, 0);
        // The mark made before the paper was in Zotero goes there with the next sync.
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert!(fake.lock().unwrap().items.iter().any(|i| i["data"]["annotationComment"] == "mine"));
    }

    fn para(id: u32, text: &str) -> model::Block {
        model::Block::Para { unit: model::Unit { id, sentences: vec![text.into()] } }
    }

    fn ko(library: &Library, id: &str) -> HashMap<u32, Vec<String>> {
        library.translations(id, crate::translate::Mode::Plain, crate::lang::Lang::Ko)
    }

    fn set_ko(library: &Library, id: &str, all: &[(u32, &str)]) {
        let all = all.iter().map(|(n, t)| (*n, vec![t.to_string()])).collect();
        library.set_translations(id, crate::translate::Mode::Plain, crate::lang::Lang::Ko, &all).unwrap();
    }

    #[test]
    fn a_copy_that_was_read_differently_gives_its_translations_to_the_right_sentences() {
        let (library, _, _) = synced_library("differently");
        let mut doc = library.doc(PAPER).unwrap().as_ref().clone();
        doc.blocks = vec![para(1, "A line only the page has."), para(2, "We assemble features from deeper layers."), para(3, "The end of it.")];
        library.save(&doc).unwrap();
        set_ko(&library, PAPER, &[(3, "끝.")]);
        doc.id = "arxiv-2612.00002".into();
        doc.blocks = vec![para(1, "We assemble features from deeper layers."), para(2, "The end of it.")];
        library.save(&doc).unwrap();
        set_ko(&library, &doc.id, &[(1, "특징을 모은다."), (2, "그 끝.")]);
        library.set_glossary(&doc.id, crate::lang::Lang::Ko, &[crate::translate::GlossaryEntry { term: "layer".into(), translation: "층".into() }]).unwrap();
        library.set_summary(&doc.id, crate::lang::Lang::Ko, "요약").unwrap();
        assert!(library.move_paper(&doc.id, PAPER));
        let all = ko(&library, PAPER);
        assert_eq!((all.get(&1), &all[&2][0][..], &all[&3][0][..]), (None, "특징을 모은다.", "끝."));
        assert_eq!(library.glossary(PAPER, crate::lang::Lang::Ko)[0].translation, "층");
        assert_eq!(library.summary(PAPER, crate::lang::Lang::Ko).as_deref(), Some("요약"));
        // What was still being made for the old copy goes to the paper, and leaves nothing behind.
        library.set_summary(&doc.id, crate::lang::Lang::Es, "late").unwrap();
        assert_eq!(library.summary(PAPER, crate::lang::Lang::Es).as_deref(), Some("late"));
        let left = std::fs::read_dir(library.root()).unwrap().flatten().filter(|f| f.file_name().to_string_lossy().starts_with("arxiv-")).count();
        assert_eq!(left, 0);
    }

    #[test]
    fn a_copy_of_which_only_the_pdf_is_here_gets_the_text_with_its_translations() {
        let (library, _, _) = synced_library("unread-copy");
        let mut doc = library.doc(PAPER).unwrap().as_ref().clone();
        doc.id = "arxiv-2612.00003".into();
        library.save(&doc).unwrap();
        set_ko(&library, &doc.id, &[(1, "특징을 모은다.")]);
        let unread = model::Doc { id: PAPER.into(), title: "Named in Zotero".into(), source: UNREAD.into(), blocks: vec![], ..doc.clone() };
        library.save(&unread).unwrap();
        assert!(library.move_paper(&doc.id, PAPER));
        let now = library.doc(PAPER).unwrap();
        assert!(!is_unread(&now) && now.title == "Named in Zotero");
        assert_eq!(ko(&library, PAPER)[&1], ["특징을 모은다."]);
    }

    #[test]
    fn a_paper_read_again_keeps_translations_with_their_sentences() {
        let (library, _, _) = synced_library("read-again");
        set_ko(&library, PAPER, &[(1, "특징을 모은다.")]);
        let mut doc = library.doc(PAPER).unwrap().as_ref().clone();
        doc.blocks = vec![para(1, "A new first line."), para(2, "We assemble features from deeper layers.")];
        crate::storage::save_read(&library, &doc).unwrap();
        assert_eq!(ko(&library, PAPER), HashMap::from([(2, vec!["특징을 모은다.".to_string()])]));
        // Its PDF alone never takes the place of its text.
        let unread = model::Doc { source: UNREAD.into(), blocks: vec![], ..doc.clone() };
        crate::storage::save_read(&library, &unread).unwrap();
        assert_eq!(library.doc(PAPER).unwrap().blocks.len(), 2);
    }

    #[test]
    fn merging_moves_notes_and_marked_pdfs_to_the_item_that_stays() {
        let (library, store, fake) = with_pdfs("merge", &[("ATTA0001", 0)]);
        let child = |key: &str, kind: &str, parent: &str| json!({"key": key, "version": 1, "data": {"key": key, "itemType": kind, "parentItem": parent, "linkMode": "imported_file", "contentType": "application/pdf", "filename": "paper.pdf"}});
        fake.lock().unwrap().items.extend([
            child("ATTA0002", "attachment", "ITEM0002"),
            child("ATTA0003", "attachment", "ITEM0002"),
            child("MARK0002", "annotation", "ATTA0002"),
            child("N0TE2222", "note", "ITEM0002"),
        ]);
        move_children(&connect(&store).unwrap().0, "ITEM0002", "ITEM0001").unwrap();
        let parent = |k: &str| fake.lock().unwrap().items.iter().find(|i| i["key"] == k).unwrap()["data"]["parentItem"].as_str().unwrap().to_string();
        assert_eq!(["ATTA0002", "ATTA0003", "MARK0002", "N0TE2222"].map(parent), ["ITEM0001", "ITEM0002", "ATTA0002", "ITEM0001"]);
        // An item without a PDF gets those there are.
        move_children(&connect(&store).unwrap().0, "ITEM0002", "ITEM0003").unwrap();
        assert_eq!(parent("ATTA0003"), "ITEM0003");
        fake.lock().unwrap().down = true;
        assert!(move_children(&connect(&store).unwrap().0, "ITEM0001", "ITEM0003").is_err());
        drop(library);
    }

    #[test]
    fn a_new_paper_opens_as_its_pdf_and_keeps_its_marks_when_the_text_is_read() {
        let (library, store, fake) = with_pdfs("pdf-first", &[("ATTA0001", 0)]);
        new_item(&library, &line_pdf(LINE, 0));
        let open = || open_pdf_first(&library, &store, "ITEM0009", Some("ATTA0009"), Some("Deeper Layers"));
        let opened = open().unwrap();
        let id = opened.meta.id.clone();
        assert_eq!((id.as_str(), opened.used_local_pdf), ("zotero-item0009", true));
        assert_eq!(fake.lock().unwrap().total, 0, "Zotero isn't waited for");
        let doc = library.doc(&id).unwrap();
        assert!(is_unread(&doc) && doc.title == "Deeper Layers");
        assert!(open().is_none(), "a paper that is here is imported as before");

        // Marked on the page before its text is there.
        let pdf = resolve_pdf_bytes_for_doc(&library, &store, &id).unwrap();
        let at = pdfmap::find_text_position(&pdfmap::from_pdf_bytes(&pdf).unwrap(), "assemble features", None).unwrap();
        let input = CreateAnnotationInput {
            annotation_type: AnnotationType::Highlight,
            color: "#ffd400".into(),
            text: "assemble features".into(),
            comment: "mine".into(),
            tags: vec![],
            anchor: None,
            page_hint: None,
            position: Some(at.position.clone()),
            page_label: None,
        };
        let mark = create_local(input, library.zotero_link(&id).as_ref(), None);
        library.update_annotations(&id, |all| all.push(mark)).unwrap();

        let read = read_text(&library, &store, &id, None, None, None).unwrap();
        assert!(!is_unread(&read) && !read.blocks.is_empty());
        assert!(!is_unread(&library.doc(&id).unwrap()) && library.pdf_map(&id).is_some());
        let marks = library.annotations(&id);
        assert_eq!((marks.len(), marks[0].comment.as_str(), marks[0].position.as_ref()), (1, "mine", Some(&at.position)));
        // Asked again, it is there.
        assert_eq!(read_text(&library, &store, &id, None, None, None).unwrap().blocks.len(), read.blocks.len());
    }

    #[test]
    fn a_paper_without_a_pdf_to_show_is_imported_as_a_whole() {
        let (library, store, _fake) = with_pdfs("pdf-first-none", &[("ATTA0001", 0)]);
        new_item(&library, b"<html>Sign in</html>");
        assert!(open_pdf_first(&library, &store, "ITEM0009", None, Some("T")).is_none());
        assert!(open_pdf_first(&library, &store, "ITEM0009", Some("ATTA0009"), Some(" ")).is_none());
        assert!(open_pdf_first(&library, &store, "ITEM0009", Some("ATTA0009"), Some("T")).is_none(), "not a PDF");
        assert!(library.doc_stamp("zotero-item0009").is_err(), "nothing is left behind");
    }

    #[test]
    fn highlights_on_the_items_other_pdf_are_found_and_new_ones_join_them() {
        let (library, store, fake) = with_pdfs("two-pdfs", &[("ATTA0001", 0), ("ATTA0002", 0)]);
        let at = mark_in_zotero(&library, &fake, "ATTA0002", "MARK0001", "assemble features");
        let done = sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!((done.pulled, done.pdf_changed), (1, false), "the same pages, so nothing to show again");
        assert_eq!(done.annotations[0].position, Some(at));
        assert_eq!(linked_to(&library), "ATTA0002");
        // Marked here, it goes to the PDF that is marked in Zotero.
        add(&library, AnnotationType::Highlight, "deeper layers", "");
        sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!(fake.lock().unwrap().items.last().unwrap()["data"]["parentItem"], "ATTA0002");
        assert_eq!(library.annotations(PAPER).len(), 2);
    }

    #[test]
    fn a_linked_pdf_removed_in_zotero_gives_way_to_the_one_that_is_left() {
        let (library, store, fake) = with_pdfs("removed-pdf", &[("ATTA0001", 0), ("ATTA0002", 40)]);
        let at = mark_in_zotero(&library, &fake, "ATTA0002", "MARK0001", "assemble features");
        fake.lock().unwrap().items[0]["data"]["deleted"] = 1.into();
        let done = sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert!(done.pdf_changed, "laid out differently: the view has to open the other one");
        assert_eq!((linked_to(&library).as_str(), &done.annotations[0].position), ("ATTA0002", &Some(at)));
        let shown = std::fs::read(resolve_pdf_file_for_doc(&library, &store, PAPER).unwrap()).unwrap();
        assert_eq!(shown, line_pdf(LINE, 40));
    }

    #[test]
    fn a_mark_still_waiting_follows_its_words_to_the_pdf_that_is_left() {
        let (library, store, fake) = with_pdfs("waiting-mark", &[("ATTA0001", 0), ("ATTA0002", 40)]);
        add(&library, AnnotationType::Highlight, "assemble features", "");
        let on = |map: &PdfMap| pdfmap::find_text_position(map, "assemble features", None).unwrap().position;
        let old = on(&library.pdf_map(PAPER).unwrap());
        library.update_annotations(PAPER, |all| all[0].position = Some(old.clone())).unwrap();
        fake.lock().unwrap().items[0]["data"]["deleted"] = 1.into();
        let done = sync_paper_annotations(&library, &store, PAPER).unwrap();
        let new = on(&library.pdf_map(PAPER).unwrap());
        assert_ne!(old, new);
        assert_eq!((done.pushed, &done.annotations[0].position), (1, &Some(new)));
    }

    #[test]
    fn a_link_to_the_item_itself_is_put_right() {
        let (library, store, fake) = with_pdfs("no-pdf-link", &[("ATTA0002", 0)]);
        let mut link = library.zotero_link(PAPER).unwrap();
        link.attachment_key = link.item_key.clone();
        library.set_zotero_link(PAPER, &link).unwrap();
        add(&library, AnnotationType::Highlight, "deeper layers", "");
        let done = sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!((done.pushed, done.failed, linked_to(&library).as_str()), (1, 0, "ATTA0002"));
        assert_eq!(fake.lock().unwrap().items.last().unwrap()["data"]["parentItem"], "ATTA0002");
    }

    #[test]
    fn marks_on_two_pdfs_are_shown_on_one_and_stay_on_their_own() {
        let (library, store, fake) = with_pdfs("both-marked", &[("ATTA0001", 0), ("ATTA0002", 40)]);
        let here = mark_in_zotero(&library, &fake, "ATTA0001", "MARK0001", "assemble features");
        let there = mark_in_zotero(&library, &fake, "ATTA0002", "MARK0002", "assemble features");
        assert_ne!(here, there);
        let done = sync_paper_annotations(&library, &store, PAPER).unwrap();
        assert_eq!((done.pulled, linked_to(&library).as_str()), (2, "ATTA0001"));
        assert!(done.annotations.iter().all(|a| a.position.as_ref() == Some(&here)), "both on the words of the PDF shown: {:#?}", done.annotations);

        // An edit of the other PDF's mark reaches it there, without moving it.
        library
            .update_annotations(PAPER, |all| {
                let a = all.iter_mut().find(|a| a.is("MARK0002")).unwrap();
                a.comment = "seen here".into();
                a.sync_state = SyncState::PendingUpdate;
            })
            .unwrap();
        for _ in 0..2 {
            let done = sync_paper_annotations(&library, &store, PAPER).unwrap();
            assert_eq!((done.annotations.len(), done.deleted), (2, 0));
        }
        let f = fake.lock().unwrap();
        let sent = &f.items.iter().find(|i| i["key"] == "MARK0002").unwrap()["data"];
        assert_eq!((&sent["annotationComment"], &sent["parentItem"]), (&json!("seen here"), &json!("ATTA0002")));
        assert_eq!(serde_json::from_str::<AnnotationPosition>(sent["annotationPosition"].as_str().unwrap()).unwrap(), there);
        drop(f);

        // Zotero can't list the item's PDFs for a moment: nothing disappears.
        let hidden: Vec<Value> = {
            let mut f = fake.lock().unwrap();
            let (pdfs, rest) = std::mem::take(&mut f.items).into_iter().partition(|i| i["data"]["itemType"] == "attachment");
            f.items = rest;
            pdfs
        };
        assert_eq!(sync_paper_annotations(&library, &store, PAPER).unwrap().annotations.len(), 2);
        fake.lock().unwrap().items.extend(hidden);

        // Removed in Zotero, it goes here too.
        fake.lock().unwrap().items.retain(|i| i["key"] != "MARK0002");
        assert_eq!(sync_paper_annotations(&library, &store, PAPER).unwrap().annotations.len(), 1);
    }

    #[test]
    fn two_syncs_at_once_upload_an_annotation_once() {
        let (library, store, fake) = synced_library("twice");
        add(&library, AnnotationType::Highlight, "We assemble features", "");
        let base = API_BASE.with(|b| b.borrow().clone());
        std::thread::scope(|s| {
            for _ in 0..3 {
                s.spawn(|| {
                    API_BASE.with(|b| *b.borrow_mut() = base.clone());
                    sync_paper_annotations(&library, &store, PAPER).unwrap();
                });
            }
        });
        assert_eq!(fake.lock().unwrap().items.len(), 1);
    }

    #[test]
    fn a_pdf_without_a_parent_item_is_a_paper() {
        let item = |data: serde_json::Value| {
            let v = serde_json::json!({ "version": 7, "links": { "enclosure": { "type": "application/pdf" } }, "data": data });
            parse_zotero_item(&v, "")
        };
        let pdf = |title: &str, file: &str| {
            item(serde_json::json!({
                "key": "SW9J2S8W", "itemType": "attachment", "linkMode": "imported_file", "title": title,
                "contentType": "application/pdf", "filename": file, "collections": ["COLL0001"], "tags": [{ "tag": "robot" }]
            }))
        };
        let got = pdf("gr00t2_whitepaper.pdf", "gr00t2_whitepaper.pdf").unwrap();
        assert_eq!((got.title.as_str(), got.item_type.as_str()), ("gr00t2 whitepaper", "attachment"));
        assert_eq!(got.attachment_key.as_deref(), Some("SW9J2S8W"), "it is its own attachment");
        assert!(got.has_cloud_pdf && got.collections == ["COLL0001"] && got.tags == ["robot"]);
        assert_eq!(pdf("PDF", "논문 정리.pdf").unwrap().title, "논문 정리");
        assert_eq!(pdf("A Real Title", "x.pdf").unwrap().title, "A Real Title");

        let other = |k: &str, v: &str| {
            let mut d = serde_json::json!({ "key": "SW9J2S8W", "itemType": "attachment", "linkMode": "imported_file", "contentType": "application/pdf", "filename": "x.pdf" });
            d[k] = v.into();
            item(d)
        };
        assert!(other("parentItem", "PARENT01").is_none(), "its parent is the paper");
        assert!(other("contentType", "text/html").is_none());
        assert!(other("itemType", "note").is_none());
    }

    #[test]
    fn parses_zotero_top_item_with_pdf_link_and_arxiv() {
        let v = serde_json::json!({
            "key": "ABC12345",
            "meta": { "parsedDate": "2017-06-12" },
            "links": {
                "attachment": {
                    "href": "https://api.zotero.org/users/99/items/PDF99999",
                    "attachmentType": "application/pdf",
                    "attachmentSize": 2215244,
                    "title": "Attention Is All You Need.pdf"
                }
            },
            "data": {
                "key": "ABC12345",
                "itemType": "journalArticle",
                "title": "Attention Is All You Need",
                "creators": [
                    { "firstName": "Ashish", "lastName": "Vaswani" },
                    { "firstName": "Noam", "lastName": "Shazeer" }
                ],
                "DOI": "10.48550/arXiv.1706.03762",
                "url": "https://arxiv.org/abs/1706.03762",
                "tags": [{ "tag": "transformer" }],
                "collections": ["COL1"],
                "dateModified": "2026-01-01T00:00:00Z"
            }
        });
        let item = parse_zotero_item(&v, "").unwrap();
        assert_eq!(item.key, "ABC12345");
        assert_eq!(item.year, "2017");
        assert_eq!(item.authors, vec!["Ashish Vaswani", "Noam Shazeer"]);
        assert_eq!(item.arxiv_id.as_deref(), Some("1706.03762"));
        assert_eq!(item.attachment_key.as_deref(), Some("PDF99999"));
        assert!(item.has_cloud_pdf);
        assert!(!item.has_local_pdf);
    }

    #[test]
    fn stores_zotero_key_privately_and_hints_last_four() {
        let dir =
            std::env::temp_dir().join(format!("openpaper-zotero-test-{}", std::process::id()));
        let store = Store::new(&dir);
        assert_eq!(store.key(), None);
        store.set_key(Some("zoteroSecretKey9876")).unwrap();
        assert_eq!(store.key().as_deref(), Some("zoteroSecretKey9876"));
        assert_eq!(store.key_hint().as_deref(), Some("9876"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join("zotero_key.json"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o077, 0);
        }
        store.set_key(None).unwrap();
        assert_eq!(store.key(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn webdav_zip_roundtrip_and_url_normalization() {
        let sample_pdf = b"%PDF-1.4\n1 0 obj <<>> endobj\nHello Zotero WebDAV!";
        let zip = pack_pdf_to_zip("Attention Is All You Need.pdf", sample_pdf);
        let extracted = extract_pdf_from_zip(&zip).unwrap();
        assert_eq!(extracted, sample_pdf);
        assert_eq!(md5_hex(b"hello"), "5d41402abc4b2a76b9719d911017c592");
        assert_eq!(
            webdav_zotero_dir("https://dav.example.com/dav/").unwrap(),
            "https://dav.example.com/dav/zotero"
        );
        assert_eq!(
            webdav_zotero_dir("https://dav.example.com/dav/zotero/").unwrap(),
            "https://dav.example.com/dav/zotero"
        );
        // Raw PDF bytes directly served by WebDAV should also succeed.
        assert_eq!(extract_pdf_from_zip(sample_pdf).unwrap(), sample_pdf);
        assert!(zip_entry_is_junk("__MACOSX/._paper.pdf"));
        assert!(zip_entry_is_junk("._paper.pdf"));
        assert!(zip_entry_is_junk(".DS_Store"));
        assert!(!zip_entry_is_junk("paper.pdf"));

        let cols = vec![
            Collection { key: "ROOT".into(), name: "Root".into(), parent_collection: None, num_items: 2 },
            Collection { key: "SUB1".into(), name: "Sub 1".into(), parent_collection: Some("ROOT".into()), num_items: 1 },
            Collection { key: "SUB2".into(), name: "Sub 2".into(), parent_collection: Some("SUB1".into()), num_items: 3 },
            Collection { key: "OTHER".into(), name: "Other".into(), parent_collection: None, num_items: 1 },
        ];
        let tree = collect_collection_subtree_bottom_up(&cols, "ROOT");
        assert_eq!(tree, vec!["SUB2", "SUB1", "ROOT"]);
    }
}
