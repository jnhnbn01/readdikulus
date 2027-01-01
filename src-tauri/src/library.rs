//! Papers and their translations as JSON files under the app data directory.

use crate::files::Held;
use crate::lang::Lang;
use crate::model::{Doc, Unit};
use crate::translate::Mode;
use crate::zotero::is_unread;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub id: String,
    pub title: String,
    pub source: String,
    pub added_at: u64,
    pub units: usize,
    /// Marked as read in the sidebar.
    #[serde(default)]
    pub read: bool,
}

/// A sidebar folder. Its first paper is the one still shown when the folder is folded.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Folder {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub papers: Vec<String>,
    #[serde(default)]
    pub open: bool,
}

const MAX_FOLDERS: usize = 200;

/// Drops bad ids and repeats, so each paper sits in at most one folder.
fn clean_folders(folders: Vec<Folder>) -> Vec<Folder> {
    let mut seen_folder = std::collections::HashSet::new();
    let mut seen_paper = std::collections::HashSet::new();
    folders
        .into_iter()
        .filter(|f| valid_id(&f.id) && seen_folder.insert(f.id.clone()))
        .take(MAX_FOLDERS)
        .map(|f| {
            let name: String = f.name.trim().chars().take(60).collect();
            Folder {
                name: if name.is_empty() {
                    "New folder".into()
                } else {
                    name
                },
                papers: f
                    .papers
                    .into_iter()
                    .filter(|p| valid_id(p) && seen_paper.insert(p.clone()))
                    .collect(),
                ..f
            }
        })
        .collect()
}

/// Legacy bundle identifiers migrated automatically to `app.readdikulus.desktop`.
const LEGACY_APP_ID: &str = "dev.rlaope.nanran";
const LEGACY_OPENPAPER_ID: &str = "dev.rlaope.openpaper";

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else if !to.exists() {
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

/// Losslessly migrates app data from legacy bundle directories (`dev.rlaope.openpaper` or
/// `dev.rlaope.nanran`) into `app_data` when the new library holds no papers or folders yet.
/// Copies from `dev.rlaope.openpaper` (leaving the original intact as a backup) so switching the
/// bundle ID to `app.readdikulus.desktop` preserves 100% of papers, translations, annotations,
/// Zotero settings, and keys.
pub fn migrate_legacy(app_data: &Path) -> std::io::Result<bool> {
    let new = app_data.join("papers");
    if has_library_data(&new) {
        return Ok(false);
    }
    let Some(parent) = app_data.parent() else {
        return Ok(false);
    };

    // 1. Migrate full app data directory from `dev.rlaope.openpaper` -> `app.readdikulus.desktop`.
    let old_openpaper = parent.join(LEGACY_OPENPAPER_ID);
    if old_openpaper != app_data
        && old_openpaper.is_dir()
        && !app_data.join(".migrated_from_openpaper").exists()
        && (has_library_data(&old_openpaper.join("papers"))
            || old_openpaper.join("settings.json").is_file()
            || old_openpaper.join("zotero.json").is_file())
    {
        copy_dir_recursive(&old_openpaper, app_data)?;
        let _ = std::fs::write(app_data.join(".migrated_from_openpaper"), b"v0.9.5\n");
        return Ok(true);
    }

    // 2. Fallback: migrate older `dev.rlaope.nanran/papers`.
    let old = parent.join(LEGACY_APP_ID).join("papers");
    if !old.is_dir() {
        return Ok(false);
    }
    if new.exists() {
        std::fs::remove_dir_all(&new)?;
    }
    std::fs::create_dir_all(app_data)?;
    std::fs::rename(&old, &new)?;
    Ok(true)
}

/// Copies WKWebView localStorage (`~/Library/WebKit/dev.rlaope.openpaper` ->
/// `~/Library/WebKit/app.readdikulus.desktop`) on macOS before the WebView launches so theme,
/// language, bookmarks, saved searches, tag colors, and open tabs survive the bundle ID upgrade.
#[cfg(target_os = "macos")]
pub fn migrate_legacy_webkit() {
    let Some(home) = std::env::var_os("HOME") else {
        return;
    };
    let webkit = PathBuf::from(home).join("Library").join("WebKit");
    let old = webkit.join(LEGACY_OPENPAPER_ID);
    let new = webkit.join("app.readdikulus.desktop");
    if old.is_dir() && !new.exists() {
        let _ = copy_dir_recursive(&old, &new);
    }
}

#[cfg(not(target_os = "macos"))]
pub fn migrate_legacy_webkit() {}

/// True when `dir` holds a paper (`*.meta.json`) or the folder list. Unreadable counts as true,
/// so nothing is ever deleted on doubt.
fn has_library_data(dir: &Path) -> bool {
    if !dir.exists() {
        return false;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return true;
    };
    entries.into_iter().any(|e| {
        e.map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name == "folders.json" || name.ends_with(".meta.json")
        })
        .unwrap_or(true)
    })
}

pub struct Library {
    root: PathBuf,
    /// Serializes translation-file read-modify-write across worker threads.
    write: Mutex<()>,
    /// Papers read lately, the last used at the end.
    docs: Mutex<Vec<KeptDoc>>,
    /// Opened copies that became Zotero papers while the app runs: what a window still saves for one goes to the other.
    moved: Mutex<HashMap<String, String>>,
    /// The PDF word maps used last, with their stamps: each new mark looks its place up in one.
    maps: Mutex<Vec<(String, String, Arc<crate::pdfmap::PdfMap>)>>,
}

struct KeptDoc {
    id: String,
    stamp: String,
    size: usize,
    doc: Arc<Doc>,
}

/// File size of the papers kept parsed in memory.
const KEPT_DOC_BYTES: usize = 100_000_000;

/// File suffix of saved translations: `<id>.<suffix>.json`. Korean keeps the names it had
/// before other languages existed (`ko`, `easy`), so older libraries stay valid.
pub fn translation_suffix(mode: Mode, lang: Lang) -> String {
    match (lang, mode) {
        (Lang::Ko, Mode::Plain) => "ko".into(),
        (Lang::Ko, Mode::Easy) => "easy".into(),
        (l, Mode::Plain) => l.code().into(),
        (l, Mode::Easy) => format!("{}.easy", l.code()),
    }
}

/// File suffix of the saved summary post: `summary` for Korean, `<lang>.summary` otherwise.
pub fn summary_suffix(lang: Lang) -> String {
    match lang {
        Lang::Ko => "summary".into(),
        l => format!("{}.summary", l.code()),
    }
}

/// File suffix of the saved reading roadmap: `<lang>.roadmap`.
pub fn roadmap_suffix(lang: Lang) -> String {
    format!("{}.roadmap", lang.code())
}

/// File suffix of the saved reading guide: `<lang>.guide`.
pub fn guide_suffix(lang: Lang) -> String {
    format!("{}.guide", lang.code())
}

/// File suffix of what the AI distilled of the paper: `<lang>.distilled`.
pub fn distilled_suffix(lang: Lang) -> String {
    format!("{}.distilled", lang.code())
}

/// File suffix of the paper's links into its code: `<lang>.code`.
pub fn code_suffix(lang: Lang) -> String {
    format!("{}.code", lang.code())
}

/// File suffix of the paper's glossary: `glossary.<lang>`.
pub fn glossary_suffix(lang: Lang) -> String {
    format!("glossary.{}", lang.code())
}

/// What was worked out for a paper besides its translations. Another copy of the paper can use it as it is.
fn made_suffixes() -> Vec<String> {
    let each = [summary_suffix, roadmap_suffix, guide_suffix, code_suffix, distilled_suffix];
    let mut out = vec!["repo".to_string()];
    out.extend(Lang::ALL.iter().flat_map(|l| each.map(|f| f(*l))));
    out
}

/// Every suffix a paper can have on disk, for every language.
fn all_suffixes() -> Vec<String> {
    let mut out: Vec<String> = ["doc", "meta", "style", "pdfmap", "align", "areas", "popups", "annotations", "zotero"]
        .map(String::from)
        .to_vec();
    out.extend(made_suffixes());
    for lang in Lang::ALL {
        out.push(translation_suffix(Mode::Plain, lang));
        out.push(translation_suffix(Mode::Easy, lang));
        out.push(glossary_suffix(lang));
    }
    out
}

/// Last dot-segments a paper id may not end with, besides language codes: they are file
/// suffixes, so `X.ja` with suffix `easy` would name the same file as `X` with `ja.easy`.
const RESERVED_SEGMENTS: [&str; 17] = [
    "distill",
    "distilled",
    "doc",
    "meta",
    "style",
    "easy",
    "summary",
    "roadmap",
    "guide",
    "code",
    "repo",
    "align",
    "areas",
    "popups",
    "pdfmap",
    "annotations",
    "zotero",
];

fn valid_id(id: &str) -> bool {
    let last = id
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !id.contains("..")
        && !id.ends_with('.')
        // Compared without case: the macOS file system usually ignores it.
        && !RESERVED_SEGMENTS.contains(&last.as_str())
        && Lang::from_code(&last).is_none()
}

/// For what someone wrote. See [`crate::files::write_lasting`].
pub(crate) fn write_durable(path: &Path, bytes: &[u8]) -> Result<(), String> {
    crate::files::write_lasting(path, bytes).map_err(|_| "Couldn't save".to_string())
}

/// Reads what was saved. A file that can't be understood is put aside, so that saving doesn't write over it.
pub(crate) fn read_or_put_aside<T: serde::de::DeserializeOwned + Default>(path: &Path) -> T {
    let Ok(bytes) = std::fs::read(path) else { return T::default() };
    serde_json::from_slice(&bytes).unwrap_or_else(|_| {
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
        let _ = std::fs::rename(path, path.with_extension(format!("broken-{at}")));
        T::default()
    })
}

/// A file that is there but can't be read now must not be written over as if it were empty.
pub(crate) fn check_readable(path: &Path) -> Result<(), String> {
    match std::fs::File::open(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err("Couldn't read what was saved before".into()),
        _ => Ok(()),
    }
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    crate::files::write_whole(path, bytes).map_err(|_| "Couldn't save".to_string())
}

impl Library {
    pub fn open(root: PathBuf) -> std::io::Result<Self> {
        std::fs::create_dir_all(&root)?;
        Ok(Self {
            root,
            write: Mutex::new(()),
            docs: Mutex::new(Vec::new()),
            moved: Mutex::default(),
            maps: Mutex::default(),
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn path(&self, id: &str, suffix: &str) -> Result<PathBuf, String> {
        if !valid_id(id) {
            return Err("Invalid paper ID".into());
        }
        Ok(self.root.join(format!("{id}.{suffix}.json")))
    }

    /// Writes something made for a paper, under the ID the paper has by now. When it was removed meanwhile,
    /// nothing is left behind. `write` must be held.
    fn put(&self, id: &str, suffix: &str, bytes: &[u8]) -> Result<(), String> {
        let id = self.current_id(id);
        if !self.path(&id, "doc")?.exists() {
            return Ok(());
        }
        write_atomic(&self.path(&id, suffix)?, bytes)
    }

    fn put_now(&self, id: &str, suffix: &str, bytes: &[u8]) -> Result<(), String> {
        let _guard = self.write.held();
        self.put(id, suffix, bytes)
    }

    /// Keeps the paper's PDF. Whole or not at all: half a file would be taken for the PDF from then on.
    pub fn save_pdf(&self, id: &str, bytes: &[u8]) -> Result<(), String> {
        let _guard = self.write.held();
        write_atomic(&self.pdf_cache_path(id)?, bytes)
    }

    pub fn save(&self, doc: &Doc) -> Result<Meta, String> {
        let meta_path = self.path(&doc.id, "meta")?;
        // Read and write the meta under the lock so a read check set meanwhile isn't lost.
        let _guard = self.write.held();
        let old = std::fs::read(&meta_path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Meta>(&b).ok());
        let read = old.as_ref().is_some_and(|m| m.read);
        let added_at = old.map(|m| m.added_at).unwrap_or_else(|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or_default()
        });
        let meta = Meta {
            id: doc.id.clone(),
            title: crate::model::clear_title(&doc.title, &doc.math),
            source: doc.source.clone(),
            added_at,
            units: doc.units().len(),
            read,
        };
        write_atomic(
            &self.path(&doc.id, "doc")?,
            &serde_json::to_vec(doc).unwrap(),
        )?;
        write_atomic(&meta_path, &serde_json::to_vec(&meta).unwrap())?;
        Ok(meta)
    }

    pub fn list(&self) -> Vec<Meta> {
        let mut out: Vec<Meta> = std::fs::read_dir(&self.root)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".meta.json"))
            .filter_map(|e| std::fs::read(e.path()).ok())
            .filter_map(|b| serde_json::from_slice(&b).ok())
            .collect();
        out.sort_by_key(|m: &Meta| std::cmp::Reverse(m.added_at));
        // Titles kept by versions before 1.6.1 may still have a formula's number, or thanks, in them. Once.
        for m in out.iter_mut().filter(|m| m.title.contains("⟦M") || m.title.find("Thanks:").is_some_and(|i| i > 0)) {
            let math = if m.title.contains("⟦M") { self.doc(&m.id).map(|d| d.math.clone()).unwrap_or_default() } else { Vec::new() };
            let title = crate::model::clear_title(&m.title, &math);
            if title != m.title {
                m.title = title;
                let _ = self.put_now(&m.id, "meta", &serde_json::to_vec(m).unwrap());
            }
        }
        out
    }

    /// The paper, kept parsed while its file stays the same: a paper with its pictures can be tens of
    /// megabytes, and translation, questions and sync all read it again and again.
    pub fn doc(&self, id: &str) -> Result<Arc<Doc>, String> {
        let stamp = self.doc_stamp(id)?;
        {
            let mut docs = self.docs.held();
            if let Some(at) = docs.iter().position(|d| d.id == id) {
                let hit = docs.remove(at);
                if hit.stamp == stamp {
                    let doc = hit.doc.clone();
                    docs.push(hit);
                    return Ok(doc);
                }
            }
        }
        let bytes = std::fs::read(self.path(id, "doc")?)
            .map_err(|_| "Couldn't find the paper".to_string())?;
        let doc: Arc<Doc> = Arc::new(
            serde_json::from_slice(&bytes).map_err(|_| "The saved paper is damaged".to_string())?,
        );
        let mut docs = self.docs.held();
        docs.retain(|d| d.id != id);
        docs.push(KeptDoc { id: id.to_string(), size: bytes.len(), stamp, doc: doc.clone() });
        // The papers used last stay, up to a fixed amount of memory (always at least this one).
        while docs.len() > 1 && docs.iter().map(|d| d.size).sum::<usize>() > KEPT_DOC_BYTES {
            docs.remove(0);
        }
        Ok(doc)
    }

    /// The paper as saved, for the reader, with addresses for its pictures (see [`crate::pictures`]): it is JSON
    /// already, so it isn't parsed and written again.
    pub fn doc_json(&self, id: &str) -> Result<String, String> {
        std::fs::read_to_string(self.path(id, "doc")?).map(|json| crate::pictures::addressed(json, id)).map_err(|e| {
            if e.kind() == std::io::ErrorKind::InvalidData {
                "The saved paper is damaged".to_string()
            } else {
                "Couldn't find the paper".to_string()
            }
        })
    }

    /// The picture at an address the reader was given, also after the paper got another ID.
    pub fn picture(&self, path: &str) -> Option<(String, Vec<u8>)> {
        crate::pictures::read(path, |id| self.path(&self.current_id(id), "doc").ok())
    }

    /// Changes whenever the saved paper does, so a copy held elsewhere can be checked without reading it.
    pub fn doc_stamp(&self, id: &str) -> Result<String, String> {
        let meta = std::fs::metadata(self.path(id, "doc")?)
            .map_err(|_| "Couldn't find the paper".to_string())?;
        let at = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        Ok(format!("{at}-{}", meta.len()))
    }

    /// Saved text for one mode and language, e.g. `<id>.ko.json` (Korean translation),
    /// `<id>.easy.json` (Korean easy explanation) or `<id>.ja.easy.json`. See [`translation_suffix`].
    pub fn translations(&self, id: &str, mode: Mode, lang: Lang) -> HashMap<u32, Vec<String>> {
        self.path(id, &translation_suffix(mode, lang))
            .ok()
            .and_then(|p| std::fs::read(p).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn glossary(&self, id: &str, lang: Lang) -> Vec<crate::translate::GlossaryEntry> {
        self.path(id, &glossary_suffix(lang))
            .ok()
            .and_then(|p| std::fs::read(p).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn set_glossary(
        &self,
        id: &str,
        lang: Lang,
        entries: &[crate::translate::GlossaryEntry],
    ) -> Result<(), String> {
        self.put_now(id, &glossary_suffix(lang), &serde_json::to_vec_pretty(entries).unwrap())
    }

    pub fn add_translations(
        &self,
        id: &str,
        mode: Mode,
        lang: Lang,
        units: &[Unit],
    ) -> Result<(), String> {
        let _guard = self.write.held();
        // A batch that finishes after the paper was removed must not leave a file behind.
        if !self.path(id, "doc")?.exists() {
            return Ok(());
        }
        let mut all = self.translations(id, mode, lang);
        for u in units {
            all.insert(u.id, u.sentences.clone());
        }
        write_atomic(
            &self.path(id, &translation_suffix(mode, lang))?,
            &serde_json::to_vec(&all).unwrap(),
        )
    }

    /// See [`crate::translate::gloss_once`]; `order` holds the unit ids in the paper's order.
    pub fn gloss_once(&self, id: &str, mode: Mode, lang: Lang, order: &[u32]) -> Result<(), String> {
        if lang != Lang::Ko {
            return Ok(());
        }
        let _guard = self.write.held();
        let mut all = self.translations(id, mode, lang);
        if !self.path(id, "doc")?.exists() || !crate::translate::gloss_once(&mut all, order) {
            return Ok(());
        }
        write_atomic(
            &self.path(id, &translation_suffix(mode, lang))?,
            &serde_json::to_vec(&all).unwrap(),
        )
    }

    pub fn set_translations(
        &self,
        id: &str,
        mode: Mode,
        lang: Lang,
        map: &HashMap<u32, Vec<String>>,
    ) -> Result<(), String> {
        let _guard = self.write.held();
        if !self.path(id, "doc")?.exists() {
            return Ok(());
        }
        write_atomic(
            &self.path(id, &translation_suffix(mode, lang))?,
            &serde_json::to_vec(map).unwrap(),
        )
    }

    /// Writing-style version of the saved Korean translation (see `translate::STYLE`); 1 when
    /// unrecorded. Other languages have no older styles.
    pub fn style(&self, id: &str) -> u32 {
        self.path(id, "style")
            .ok()
            .and_then(|p| std::fs::read(p).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or(1)
    }

    pub fn set_style(&self, id: &str, style: u32) -> Result<(), String> {
        self.put_now(id, "style", style.to_string().as_bytes())
    }

    /// The saved summary post in `lang` (see [`summary_suffix`]), if one was made.
    pub fn summary(&self, id: &str, lang: Lang) -> Option<String> {
        let bytes = std::fs::read(self.path(id, &summary_suffix(lang)).ok()?).ok()?;
        serde_json::from_slice::<String>(&bytes)
            .ok()
            .filter(|s| !s.trim().is_empty())
    }

    pub fn set_summary(&self, id: &str, lang: Lang, text: &str) -> Result<(), String> {
        self.put_now(id, &summary_suffix(lang), &serde_json::to_vec(text).unwrap())
    }

    /// The saved reading guide, as it was made. `guide::fit` points it at the paper as it is now.
    pub fn guide(&self, id: &str, lang: Lang) -> Option<crate::guide::Guide> {
        serde_json::from_slice(&std::fs::read(self.path(id, &guide_suffix(lang)).ok()?).ok()?).ok()
    }

    pub fn set_guide(&self, id: &str, lang: Lang, guide: &crate::guide::Guide) -> Result<(), String> {
        self.put_now(id, &guide_suffix(lang), &serde_json::to_vec(guide).unwrap())
    }

    /// What the AI distilled of the paper, as it was made. `distill::fit` points it at the paper as it is now.
    pub fn distilled(&self, id: &str, lang: Lang) -> Option<crate::distill::Written> {
        serde_json::from_slice(&std::fs::read(self.path(id, &distilled_suffix(lang)).ok()?).ok()?).ok()
    }

    pub fn set_distilled(&self, id: &str, lang: Lang, written: &crate::distill::Written) -> Result<(), String> {
        self.put_now(id, &distilled_suffix(lang), &serde_json::to_vec(written).unwrap())
    }

    fn distill_path(&self, id: &str) -> PathBuf {
        self.root.join(format!("{id}.distill.json"))
    }

    /// What the reader distilled of a paper. It is theirs, so it stays when the paper's own files go.
    pub fn distill(&self, id: &str) -> crate::distill::Distill {
        if !valid_id(id) {
            return Default::default();
        }
        read_or_put_aside(&self.distill_path(id))
    }

    pub fn set_distill(&self, id: &str, distill: &crate::distill::Distill) -> Result<(), String> {
        if !valid_id(id) {
            return Err("Couldn't find the paper".into());
        }
        let _guard = self.write.held();
        check_readable(&self.distill_path(id))?;
        write_durable(&self.distill_path(id), &serde_json::to_vec(distill).unwrap())
    }

    /// Every paper something was distilled of, by its id.
    pub fn distills(&self) -> Vec<(String, crate::distill::Distill)> {
        let names = std::fs::read_dir(&self.root).into_iter().flatten().flatten().filter_map(|e| e.file_name().into_string().ok());
        names.filter_map(|n| n.strip_suffix(".distill.json").map(String::from)).map(|id| (id.clone(), self.distill(&id))).filter(|(_, d)| d.is_written()).collect()
    }

    /// The saved links into the paper's code. `codelink::fit` points them at the paper as it is now.
    pub fn code(&self, id: &str, lang: Lang) -> Option<crate::codelink::CodeMap> {
        serde_json::from_slice(&std::fs::read(self.path(id, &code_suffix(lang)).ok()?).ok()?).ok()
    }

    pub fn set_code(&self, id: &str, lang: Lang, map: &crate::codelink::CodeMap) -> Result<(), String> {
        self.put_now(id, &code_suffix(lang), &serde_json::to_vec(map).unwrap())
    }

    /// Changes the saved links, one change at a time: two answers may arrive together.
    pub fn change_code(&self, id: &str, lang: Lang, change: impl FnOnce(&mut crate::codelink::CodeMap)) -> Result<crate::codelink::CodeMap, String> {
        let _guard = self.write.held();
        let mut map = self.code(id, lang).ok_or("The code links are gone. Link the code again")?;
        change(&mut map);
        self.put(id, &code_suffix(lang), &serde_json::to_vec(&map).unwrap())?;
        Ok(map)
    }

    /// The paper's repository as it was downloaded, for every language.
    pub fn repo(&self, id: &str) -> Option<crate::coderepo::Repo> {
        serde_json::from_slice(&std::fs::read(self.path(id, "repo").ok()?).ok()?).ok()
    }

    pub fn set_repo(&self, id: &str, repo: &crate::coderepo::Repo) -> Result<(), String> {
        self.put_now(id, "repo", &serde_json::to_vec(repo).unwrap())
    }

    /// Marks a paper read or not. Returns its updated info.
    pub fn meta(&self, id: &str) -> Option<Meta> {
        self.doc_stamp(id).ok()?;
        serde_json::from_slice(&std::fs::read(self.path(id, "meta").ok()?).ok()?).ok()
    }

    pub fn set_read(&self, id: &str, read: bool) -> Result<Meta, String> {
        let _guard = self.write.held();
        let path = self.path(id, "meta")?;
        let mut meta: Meta = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .ok_or_else(|| "Couldn't find the paper".to_string())?;
        meta.read = read;
        write_atomic(&path, &serde_json::to_vec(&meta).unwrap())?;
        Ok(meta)
    }

    /// The saved roadmap of a paper in `lang`, if any. Falls back to any other language saved for
    /// this paper so switching UI language never hides an existing roadmap.
    pub fn roadmap(&self, id: &str, lang: Lang) -> Option<crate::roadmap::Roadmap> {
        if let Some(r) = self
            .path(id, &roadmap_suffix(lang))
            .ok()
            .and_then(|p| std::fs::read(p).ok())
            .and_then(|b| serde_json::from_slice::<crate::roadmap::Roadmap>(&b).ok())
        {
            return Some(r);
        }
        for other in Lang::ALL {
            if other == lang {
                continue;
            }
            if let Some(r) = self
                .path(id, &roadmap_suffix(other))
                .ok()
                .and_then(|p| std::fs::read(p).ok())
                .and_then(|b| serde_json::from_slice::<crate::roadmap::Roadmap>(&b).ok())
            {
                return Some(r);
            }
        }
        None
    }

    /// Lists all saved reading roadmaps on disk (newest first) so users can always reopen them.
    pub fn list_roadmaps(&self, preferred_lang: Lang) -> Vec<(String, crate::roadmap::Roadmap)> {
        let mut by_doc: HashMap<String, crate::roadmap::Roadmap> = HashMap::new();
        let Ok(entries) = std::fs::read_dir(&self.root) else {
            return Vec::new();
        };
        for ent in entries.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            let Some(stem) = name.strip_suffix(".roadmap.json") else {
                continue;
            };
            let Some((doc_id, code)) = stem.rsplit_once('.') else {
                continue;
            };
            let Some(file_lang) = Lang::from_code(code) else {
                continue;
            };
            let Ok(bytes) = std::fs::read(ent.path()) else {
                continue;
            };
            let Ok(rm) = serde_json::from_slice::<crate::roadmap::Roadmap>(&bytes) else {
                continue;
            };
            let replace = match by_doc.get(doc_id) {
                None => true,
                Some(prev) => {
                    if file_lang == preferred_lang && prev.lang != preferred_lang {
                        true
                    } else if prev.lang == preferred_lang && file_lang != preferred_lang {
                        false
                    } else {
                        rm.created_at > prev.created_at
                    }
                }
            };
            if replace {
                by_doc.insert(doc_id.to_string(), rm);
            }
        }
        let mut out: Vec<(String, crate::roadmap::Roadmap)> = by_doc.into_iter().collect();
        out.sort_by(|a, b| b.1.created_at.cmp(&a.1.created_at));
        out
    }

    pub fn set_roadmap(
        &self,
        id: &str,
        lang: Lang,
        roadmap: &crate::roadmap::Roadmap,
    ) -> Result<(), String> {
        self.put_now(id, &roadmap_suffix(lang), &serde_json::to_vec(roadmap).unwrap())
    }

    fn saved_pdf_map(&self, id: &str) -> Option<crate::pdfmap::PdfMap> {
        let bytes = std::fs::read(self.path(id, "pdfmap").ok()?).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    /// Saved PDF word coordinate map, if this paper came from a PDF. A map made by an older
    /// version of the reader doesn't count (see [`Self::has_old_pdf_map`]).
    pub fn pdf_map(&self, id: &str) -> Option<Arc<crate::pdfmap::PdfMap>> {
        let stamp = self.pdf_map_stamp(id)?;
        if let Some((_, _, map)) = self.maps.held().iter().find(|(of, at, _)| of == id && *at == stamp) {
            return Some(map.clone());
        }
        let map = Arc::new(self.saved_pdf_map(id).filter(|m| m.version >= crate::pdfmap::VERSION)?);
        let mut maps = self.maps.held();
        maps.retain(|(of, ..)| of != id);
        // Two papers can be side by side.
        maps.truncate(1);
        maps.insert(0, (id.to_string(), stamp, map.clone()));
        Some(map)
    }

    pub fn has_old_pdf_map(&self, id: &str) -> bool {
        self.saved_pdf_map(id).is_some_and(|m| m.version < crate::pdfmap::VERSION)
    }

    /// Where the paper's sentences are in its PDF, as it was worked out for the same text and map.
    pub fn alignment(&self, id: &str, of: &str) -> Option<String> {
        let saved = std::fs::read_to_string(self.path(id, "align").ok()?).ok()?;
        saved.strip_prefix(of)?.strip_prefix('\n').map(String::from)
    }

    pub fn set_alignment(&self, id: &str, of: &str, json: &str) {
        let _ = self.put_now(id, "align", format!("{of}\n{json}").as_bytes());
    }

    /// Where the figures and tables are on the PDF's pages, as it was worked out for the same map.
    pub fn pdf_areas(&self, id: &str, of: &str) -> Option<String> {
        let saved = std::fs::read_to_string(self.path(id, "areas").ok()?).ok()?;
        saved.strip_prefix(of)?.strip_prefix('\n').map(String::from)
    }

    pub fn set_pdf_areas(&self, id: &str, of: &str, json: &str) {
        let _ = self.put_now(id, "areas", format!("{of}\n{json}").as_bytes());
    }

    /// The pieces of the paper that stand in windows of their own, as [`crate::satellite`] keeps them.
    pub fn popups(&self, id: &str) -> Vec<serde_json::Value> {
        let read = || serde_json::from_slice(&std::fs::read(self.path(id, "popups").ok()?).ok()?).ok();
        read().unwrap_or_default()
    }

    pub fn set_popups(&self, id: &str, all: &[serde_json::Value]) {
        if !all.is_empty() {
            let _ = self.put_now(id, "popups", &serde_json::to_vec(all).unwrap());
        } else if let Ok(path) = self.path(&self.current_id(id), "popups") {
            let _guard = self.write.held();
            let _ = std::fs::remove_file(path);
        }
    }

    /// Changes whenever the map does.
    pub fn pdf_map_stamp(&self, id: &str) -> Option<String> {
        let meta = std::fs::metadata(self.path(id, "pdfmap").ok()?).ok()?;
        let at = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
        Some(format!("{}-{}", at.as_nanos(), meta.len()))
    }

    /// Saves the map. Marks that were placed with an older map move to where this one has their
    /// text.
    pub fn set_pdf_map(&self, id: &str, map: &crate::pdfmap::PdfMap) -> Result<(), String> {
        if let Some(old) = self.saved_pdf_map(id).filter(|m| m.version < map.version) {
            if !self.annotations(id).is_empty() {
                let doc = self.doc(id).ok();
                let shown = self.zotero_link(id).map(|l| l.attachment_key);
                self.update_annotations(id, |all| {
                    // A mark on another PDF of the paper keeps its place there.
                    for a in all.iter_mut().filter(|a| a.zotero_key.is_none() || a.parent_attachment.is_none() || a.parent_attachment == shown) {
                        let source = crate::annotations::source_sentence(doc.as_deref(), a);
                        crate::annotations::relocate(a, &old, map, source.as_deref());
                    }
                })?;
            }
        }
        let _guard = self.write.held();
        if !self.path(id, "doc")?.exists() {
            return Ok(());
        }
        write_atomic(
            &self.path(id, "pdfmap")?,
            &serde_json::to_vec(map).unwrap(),
        )
    }

    /// Saved Zotero item/attachment link for a paper imported from Zotero.
    pub fn zotero_link(&self, id: &str) -> Option<crate::annotations::ZoteroLink> {
        let bytes = std::fs::read(self.path(id, "zotero").ok()?).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    pub fn set_zotero_link(
        &self,
        id: &str,
        link: &crate::annotations::ZoteroLink,
    ) -> Result<(), String> {
        let _guard = self.write.held();
        if !self.path(id, "doc")?.exists() {
            return Ok(());
        }
        write_atomic(
            &self.path(id, "zotero")?,
            &serde_json::to_vec(link).unwrap(),
        )
    }

    /// Saved annotations (highlights, underlines, notes, ink, etc.) for a paper.
    pub fn annotations(&self, id: &str) -> Vec<crate::annotations::Annotation> {
        self.path(id, "annotations").map(|p| read_or_put_aside(&p)).unwrap_or_default()
    }

    pub fn set_annotations(
        &self,
        id: &str,
        annotations: &[crate::annotations::Annotation],
    ) -> Result<(), String> {
        let _guard = self.write.held();
        if !self.path(id, "doc")?.exists() {
            return Ok(());
        }
        write_durable(
            &self.path(id, "annotations")?,
            &serde_json::to_vec(annotations).unwrap(),
        )
    }

    /// Puts the TeX the AI read into the equation that shows `picture`. Nothing is saved when the
    /// paper was made again in the meantime and has another block there.
    pub fn set_equation_tex(&self, id: &str, block: usize, picture: &str, lines: &[String]) -> Result<(), String> {
        static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
        let _one = ONE_AT_A_TIME.held();
        let mut doc = self.doc(id)?.as_ref().clone();
        match doc.blocks.get_mut(block) {
            Some(crate::model::Block::Equation { tex, image: Some(i), read }) if i == picture => {
                *tex = lines.to_vec();
                *read = true;
            }
            _ => return Ok(()),
        }
        self.save(&doc).map(|_| ())
    }

    /// Changes a paper's annotations in one step. Everything that edits them goes through here, so
    /// a sync that spends seconds on the network never writes back a list from before an edit.
    pub fn update_annotations<R>(
        &self,
        id: &str,
        change: impl FnOnce(&mut Vec<crate::annotations::Annotation>) -> R,
    ) -> Result<R, String> {
        let _guard = self.write.held();
        check_readable(&self.path(id, "annotations")?)?;
        let mut all = self.annotations(id);
        let out = change(&mut all);
        if self.path(id, "doc")?.exists() {
            let (path, bytes) = (self.path(id, "annotations")?, serde_json::to_vec(&all).unwrap());
            if !std::fs::read(&path).is_ok_and(|now| now == bytes) {
                write_durable(&path, &bytes)?;
            }
        }
        Ok(out)
    }

    /// Papers that have saved annotations.
    pub fn annotated_ids(&self) -> Vec<String> {
        std::fs::read_dir(&self.root)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| Some(e.file_name().to_str()?.strip_suffix(".annotations.json")?.to_string()))
            .collect()
    }

    pub fn pdf_cache_path(&self, id: &str) -> Result<PathBuf, String> {
        if !valid_id(id) {
            return Err("Invalid paper ID".into());
        }
        Ok(self.root.join(format!("{id}.source.pdf")))
    }

    /// Hands what one copy of a paper has over to another copy: its text and PDF when that has none, translations,
    /// AI results, glossaries, marks and notes. What the other copy has stays. The two may have been read
    /// differently (one from the web page, one from the PDF), so translations and marks go by their sentences.
    pub fn migrate_paper_cache(&self, from_id: &str, to_id: &str) -> Result<bool, String> {
        if from_id == to_id || !valid_id(from_id) || !valid_id(to_id) {
            return Ok(false);
        }
        if !self.path(from_id, "doc")?.exists() {
            return Ok(false);
        }
        let from = self.doc(from_id)?;
        let mut migrated = false;
        let copy = |suffix: &str| -> bool {
            match (self.path(from_id, suffix), self.path(to_id, suffix)) {
                (Ok(f), Ok(t)) => f.exists() && !t.exists() && std::fs::copy(f, t).is_ok(),
                _ => false,
            }
        };

        if !self.path(to_id, "doc")?.exists() {
            let mut doc = from.as_ref().clone();
            doc.id = to_id.to_string();
            self.save(&doc)?;
            migrated = true;
            copy("pdfmap");
            copy("popups");
            if let (Ok(f), Ok(t)) = (self.pdf_cache_path(from_id), self.pdf_cache_path(to_id)) {
                if f.exists() && !t.exists() {
                    let _ = std::fs::copy(f, t);
                }
            }
            if self.meta(from_id).is_some_and(|m| m.read) {
                let _ = self.set_read(to_id, true);
            }
        } else if let Some(to) = self.doc(to_id).ok().filter(|to| is_unread(to) && !is_unread(&from)) {
            // Only its PDF is there so far: with the text come the translations of it.
            let mut doc = from.as_ref().clone();
            doc.id = to_id.to_string();
            doc.title = to.title.clone();
            self.save(&doc)?;
            migrated = true;
        }
        let to = self.doc(to_id)?;

        for lang in Lang::ALL {
            for mode in [Mode::Plain, Mode::Easy] {
                let had = self.translations(from_id, mode, lang);
                if had.is_empty() {
                    continue;
                }
                let mut all = self.translations(to_id, mode, lang);
                let before = all.len();
                if before == 0 && mode == Mode::Plain && lang == Lang::Ko {
                    copy("style");
                }
                for (unit, sentences) in crate::storage::fitting(&from, &to, &had) {
                    all.entry(unit).or_insert(sentences);
                }
                if all.len() > before {
                    self.set_translations(to_id, mode, lang, &all)?;
                    migrated = true;
                }
            }
            let mut words = self.glossary(to_id, lang);
            let before = words.len();
            for w in self.glossary(from_id, lang) {
                if !words.iter().any(|x| x.term.eq_ignore_ascii_case(&w.term)) {
                    words.push(w);
                }
            }
            if words.len() > before {
                self.set_glossary(to_id, lang, &words)?;
                migrated = true;
            }
        }
        for suffix in made_suffixes() {
            migrated |= copy(&suffix);
        }

        // Merge local annotations without duplicates.
        let mut marks = self.annotations(from_id);
        if !marks.is_empty() {
            crate::storage::point_marks(&mut marks, &from, &to);
            let changed = self.update_annotations(to_id, |dst| {
                let mut seen_ids: std::collections::HashSet<String> =
                    dst.iter().map(|a| a.id.clone()).collect();
                let before = dst.len();
                dst.extend(marks.into_iter().filter(|a| seen_ids.insert(a.id.clone())));
                dst.len() > before
            })?;
            migrated |= changed;
        }

        // Merge local child notes (`<id>.notes.json`).
        let from_notes_path = self.root.join(format!("{from_id}.notes.json"));
        let to_notes_path = self.root.join(format!("{to_id}.notes.json"));
        if from_notes_path.exists() {
            if !to_notes_path.exists() {
                let _ = std::fs::copy(&from_notes_path, &to_notes_path);
                migrated = true;
            } else if let (Ok(fb), Ok(tb)) = (
                std::fs::read(&from_notes_path),
                std::fs::read(&to_notes_path),
            ) {
                if let (Ok(mut dst_v), Ok(src_v)) = (
                    serde_json::from_slice::<Vec<serde_json::Value>>(&tb),
                    serde_json::from_slice::<Vec<serde_json::Value>>(&fb),
                ) {
                    let mut seen: std::collections::HashSet<String> = dst_v
                        .iter()
                        .filter_map(|v| v["id"].as_str().map(String::from))
                        .collect();
                    let mut changed = false;
                    for item in src_v {
                        if let Some(nid) = item["id"].as_str() {
                            if seen.insert(nid.to_string()) {
                                dst_v.push(item);
                                changed = true;
                            }
                        }
                    }
                    if changed {
                        if let Ok(bytes) = serde_json::to_vec_pretty(&dst_v) {
                            let _ = write_atomic(&to_notes_path, &bytes);
                            migrated = true;
                        }
                    }
                }
            }
        }

        let (ours, theirs) = (self.distill(from_id), self.distill(to_id));
        if ours.is_written() {
            self.set_distill(to_id, &crate::distill::join(ours, theirs))?;
            migrated = true;
        }

        Ok(migrated)
    }

    /// The copies of an arXiv paper that were opened to read, whatever version their ID carries.
    pub fn arxiv_copies(&self, arxiv_id: &str) -> Vec<String> {
        let bare = |id: &str| crate::search::strip_version(id).to_ascii_lowercase();
        let wanted = bare(arxiv_id);
        self.list()
            .into_iter()
            .map(|m| m.id)
            .filter(|id| id.strip_prefix("arxiv-").is_some_and(|a| bare(&a.replace('_', "/")) == wanted))
            .collect()
    }

    /// Hands what a paper opened to read has (translations, marks, notes, AI results) over to its
    /// Zotero copy `to_id`, then removes the opened copy: with both here, the old one would open again
    /// and its marks would never reach Zotero. False when it stays, because `to_id` is not here or
    /// something of the reader's did not arrive.
    pub fn move_paper(&self, from_id: &str, to_id: &str) -> bool {
        if from_id == to_id || from_id.starts_with("zotero-") {
            return false;
        }
        let Some(from) = self.meta(from_id) else { return false };
        if self.meta(to_id).is_none() || self.migrate_paper_cache(from_id, to_id).is_err() {
            return false;
        }
        if from.read {
            let _ = self.set_read(to_id, true);
        }
        let there: std::collections::HashSet<String> = self.annotations(to_id).into_iter().map(|a| a.id).collect();
        let marks_arrived = self.annotations(from_id).iter().all(|a| there.contains(&a.id));
        let notes = |id: &str| std::fs::read(self.root.join(format!("{id}.notes.json"))).ok();
        let note_ids = |bytes: Vec<u8>| -> Option<std::collections::HashSet<String>> {
            let all: Vec<serde_json::Value> = serde_json::from_slice(&bytes).ok()?;
            Some(all.iter().filter_map(|n| n["id"].as_str().map(String::from)).collect())
        };
        let notes_arrived = match notes(from_id) {
            None => true,
            Some(old) => match (note_ids(old), notes(to_id).and_then(note_ids)) {
                (Some(old), Some(new)) => old.is_subset(&new),
                _ => false,
            },
        };
        if !marks_arrived || !notes_arrived {
            return false;
        }
        let mut folders = self.folders();
        if folders.iter().any(|f| f.papers.iter().any(|p| p == from_id)) {
            for f in &mut folders {
                let has = f.papers.iter().any(|p| p == to_id);
                f.papers.iter_mut().filter(|p| *p == from_id && !has).for_each(|p| *p = to_id.to_string());
            }
            let _ = self.set_folders(folders);
        }
        if self.remove(from_id).is_err() {
            return false;
        }
        let _ = std::fs::remove_file(self.root.join(format!("{from_id}.notes.json")));
        // It was handed over above.
        if self.distill(to_id).text.contains(self.distill(from_id).text.trim()) {
            let _ = std::fs::remove_file(self.distill_path(from_id));
        }
        self.goes_on_as(from_id, to_id);
        true
    }

    /// Remembers that the paper `from_id` is `to_id` from now on.
    pub fn goes_on_as(&self, from_id: &str, to_id: &str) {
        self.moved.held().insert(from_id.to_string(), to_id.to_string());
    }

    /// The paper `id` goes on as, after [`Self::move_paper`]; `id` itself while it is here.
    pub fn current_id(&self, id: &str) -> String {
        if self.meta(id).is_some() {
            return id.to_string();
        }
        self.moved.held().get(id).cloned().unwrap_or_else(|| id.to_string())
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        let _guard = self.write.held();
        // Marks that Zotero doesn't have as they are here stay, and are sent when the paper is here again.
        let unsent = self.zotero_link(id).is_some() && self.annotations(id).iter().any(|a| a.sync_state != crate::annotations::SyncState::Synced);
        for suffix in all_suffixes() {
            if !(unsent && suffix == "annotations") {
                let _ = std::fs::remove_file(self.path(id, &suffix)?);
            }
        }
        if let Ok(pdf_path) = self.pdf_cache_path(id) {
            let _ = std::fs::remove_file(pdf_path);
        }
        // Notes that Zotero has too. One that is only here stays, and is there again when the paper is.
        let notes = self.root.join(format!("{id}.notes.json"));
        let sent = std::fs::read(&notes)
            .ok()
            .and_then(|b| serde_json::from_slice::<Vec<serde_json::Value>>(&b).ok())
            .is_some_and(|all| all.iter().all(|n| n["syncState"] == "synced"));
        if sent {
            let _ = std::fs::remove_file(notes);
        }
        let mut folders = self.folders();
        if folders.iter().any(|f| f.papers.iter().any(|p| p == id)) {
            for f in &mut folders {
                f.papers.retain(|p| p != id);
            }
            self.write_folders(&folders)?;
        }
        Ok(())
    }

    fn folders_path(&self) -> PathBuf {
        self.root.join("folders.json")
    }

    /// Sidebar folders in display order (`folders.json`); empty when there are none yet.
    pub fn folders(&self) -> Vec<Folder> {
        read_or_put_aside(&self.folders_path())
    }

    /// Replaces every folder at once and returns what was kept.
    pub fn set_folders(&self, folders: Vec<Folder>) -> Result<Vec<Folder>, String> {
        let _guard = self.write.held();
        check_readable(&self.folders_path())?;
        let folders = clean_folders(folders);
        self.write_folders(&folders)?;
        Ok(folders)
    }

    fn write_folders(&self, folders: &[Folder]) -> Result<(), String> {
        write_durable(&self.folders_path(), &serde_json::to_vec(folders).unwrap())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Builder;

    #[test]
    fn rejects_path_like_ids() {
        for id in ["../x", "a/b", "", "a..b"] {
            assert!(!valid_id(id), "{id}");
        }
        assert!(valid_id("arxiv-1706.03762v7"));
        assert!(valid_id("arxiv-hep-th_9901001"));
        assert!(valid_id("arxiv-1706.03762"));
        assert!(valid_id(&format!("pdf-{}", "0123456789abcdef".repeat(2))));
        assert!(valid_id("arxiv-2101.00001.v2x"));
    }

    #[test]
    fn rejects_ids_that_collide_with_file_suffixes() {
        for id in [
            "x.ja",
            "x.KO",
            "x.De",
            "x.easy",
            "x.summary",
            "x.doc",
            "x.meta",
            "x.style",
            "x.",
            "x.ja.EASY",
            "pt",
        ] {
            assert!(!valid_id(id), "{id}");
        }
        // Every on-disk name belongs to exactly one (valid id, suffix) pair.
        let ids = ["x", "x.y", "arxiv-1706.03762v7"];
        let mut seen = std::collections::HashSet::new();
        for id in ids {
            for suffix in all_suffixes() {
                assert!(seen.insert(format!("{id}.{suffix}").to_lowercase()));
            }
        }
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("openpaper-lib-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn unit0() -> Unit {
        Unit {
            id: 0,
            sentences: vec!["하나.".into(), "둘.".into()],
        }
    }

    #[test]
    fn round_trips_docs_and_translations() {
        let dir = temp_dir("roundtrip");
        let lib = Library::open(dir.clone()).unwrap();
        let mut b = Builder::default();
        b.title = "T".into();
        b.para("One. Two.");
        let doc = b.finish("pdf-abc".into(), "a.pdf");
        lib.save(&doc).unwrap();
        assert_eq!(lib.list()[0].units, 1);
        lib.add_translations("pdf-abc", Mode::Plain, Lang::Ko, &[unit0()])
            .unwrap();
        assert_eq!(
            lib.translations("pdf-abc", Mode::Plain, Lang::Ko)[&0].len(),
            2
        );
        assert!(lib.translations("pdf-abc", Mode::Easy, Lang::Ko).is_empty());
        assert!(
            lib.translations("pdf-abc", Mode::Plain, Lang::Ja)
                .is_empty()
        );
        assert_eq!(lib.style("pdf-abc"), 1);
        lib.set_style("pdf-abc", 2).unwrap();
        assert_eq!(lib.style("pdf-abc"), 2);
        let f = |id: &str, papers: &[&str]| Folder {
            id: id.into(),
            name: format!("  {id}  "),
            papers: papers.iter().map(|p| p.to_string()).collect(),
            open: false,
        };
        let kept = lib
            .set_folders(vec![
                f("a", &["pdf-abc", "x"]),
                f("b", &["pdf-abc", "../y"]),
                f("a", &[]),
            ])
            .unwrap();
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].name, "a");
        assert_eq!(kept[1].papers, Vec::<String>::new());
        assert_eq!(lib.folders(), kept);
        lib.remove("pdf-abc").unwrap();
        assert!(lib.list().is_empty());
        assert_eq!(lib.folders()[0].papers, vec!["x".to_string()]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn empty_folder_name_gets_default() {
        let kept = clean_folders(vec![Folder {
            id: "a".into(),
            name: "   ".into(),
            papers: vec![],
            open: false,
        }]);
        assert_eq!(kept[0].name, "New folder");
    }

    #[test]
    fn file_names_per_language() {
        let dir = temp_dir("names");
        let lib = Library::open(dir.clone()).unwrap();
        let name = |mode, lang| format!("x.{}.json", translation_suffix(mode, lang));
        // Korean keeps the names it had before other languages existed.
        assert_eq!(name(Mode::Plain, Lang::Ko), "x.ko.json");
        assert_eq!(name(Mode::Easy, Lang::Ko), "x.easy.json");
        assert_eq!(summary_suffix(Lang::Ko), "summary");
        assert_eq!(name(Mode::Plain, Lang::Ja), "x.ja.json");
        assert_eq!(name(Mode::Easy, Lang::De), "x.de.easy.json");
        assert_eq!(summary_suffix(Lang::Zh), "zh.summary");
        // Every suffix is distinct, so no language can read another's file.
        let all = all_suffixes();
        let unique: std::collections::HashSet<_> = all.iter().collect();
        assert_eq!(unique.len(), all.len());

        let mut b = Builder::default();
        b.para("One. Two.");
        lib.save(&b.finish("x".into(), "a.pdf")).unwrap();
        lib.add_translations("x", Mode::Plain, Lang::Ja, &[unit0()])
            .unwrap();
        lib.set_summary("x", Lang::Es, "post").unwrap();
        assert!(dir.join("x.ja.json").is_file());
        assert!(dir.join("x.es.summary.json").is_file());
        assert_eq!(lib.summary("x", Lang::Es).as_deref(), Some("post"));
        assert_eq!(lib.summary("x", Lang::Ko), None);
        assert!(lib.translations("x", Mode::Plain, Lang::Ko).is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn no_translation_file_after_remove() {
        let dir = temp_dir("late");
        let lib = Library::open(dir.clone()).unwrap();
        let mut b = Builder::default();
        b.para("One. Two.");
        let doc = b.finish("p2".into(), "a.pdf");
        lib.save(&doc).unwrap();
        lib.remove("p2").unwrap();
        // A batch still in flight finishes after the removal.
        lib.add_translations("p2", Mode::Plain, Lang::Ja, &[unit0()])
            .unwrap();
        assert!(!dir.join("p2.ja.json").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn remove_deletes_every_language() {
        let dir = temp_dir("remove");
        let lib = Library::open(dir.clone()).unwrap();
        for suffix in all_suffixes() {
            std::fs::write(dir.join(format!("p1.{suffix}.json")), "{}").unwrap();
        }
        // Another paper whose id starts with the same text must survive.
        std::fs::write(dir.join("p1x.ja.json"), "{}").unwrap();
        lib.remove("p1").unwrap();
        let left: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(left, ["p1x.ja.json"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn migrates_the_legacy_library_once() {
        let root = temp_dir("migrate");
        let old = root.join("dev.rlaope.nanran/papers");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("a.meta.json"), "{}").unwrap();
        let app_data = root.join("dev.rlaope.openpaper");
        assert!(migrate_legacy(&app_data).unwrap());
        assert!(app_data.join("papers/a.meta.json").is_file());
        assert!(!old.exists());
        std::fs::remove_dir_all(root.join("dev.rlaope.openpaper")).unwrap();
        // An empty new library, e.g. made by a dev run, does not block the move.
        let old = root.join("dev.rlaope.nanran/papers");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("folders.json"), "[]").unwrap();
        std::fs::create_dir_all(app_data.join("papers")).unwrap();
        std::fs::write(app_data.join("papers/stray.tmp"), "").unwrap();
        assert!(migrate_legacy(&app_data).unwrap());
        assert!(app_data.join("papers/folders.json").is_file());
        assert!(!app_data.join("papers/stray.tmp").exists());
        assert!(!old.exists());
        // An existing new library is never replaced.
        std::fs::create_dir_all(&old).unwrap();
        assert!(!migrate_legacy(&app_data).unwrap());
        assert!(old.exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_kept_paper_is_dropped_when_it_is_saved_again() {
        let dir = temp_dir("kept");
        let lib = Library::open(dir.clone()).unwrap();
        let mut doc = Doc {
            id: "p1".into(),
            title: "First".into(),
            source: String::new(),
            blocks: vec![],
            math: vec![],
            anchors: HashMap::new(),
            reader: 0,
            pictures: false,
        };
        lib.save(&doc).unwrap();
        let a = lib.doc("p1").unwrap();
        assert!(Arc::ptr_eq(&a, &lib.doc("p1").unwrap()));
        let stamp = lib.doc_stamp("p1").unwrap();
        doc.title = "Other".into();
        lib.save(&doc).unwrap();
        assert_ne!(stamp, lib.doc_stamp("p1").unwrap());
        assert_eq!(lib.doc("p1").unwrap().title, "Other");
        assert!(lib.doc_json("p1").unwrap().contains("Other"));
        std::fs::remove_file(dir.join("p1.doc.json")).unwrap();
        assert!(lib.doc("p1").is_err());
    }

}
