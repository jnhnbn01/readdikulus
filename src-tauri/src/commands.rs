//! Tauri commands and the translation job runner.

use crate::files::Held;
use crate::annotations::{
    self, Annotation, CreateAnnotationInput, SyncState, SyncSummary, UpdateAnnotationInput,
    ZoteroLink,
};
use crate::lang::{self, Lang, LangInfo};
use crate::library::{Folder, Library, Meta};
use crate::model::{self, Doc};
use crate::translate::Mode;
use crate::{
    arxiv, ask, coderepo, distill, distill_note, graph, hotpapers, hybrid, llm, mindmap, pdf, prompts,
    recommend, resources, roadmap, satellite, search, storage, translate, update, zotero,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::State;

#[derive(Default)]
pub(crate) struct Job {
    title: String,
    /// Units already translated before this job started (0 on redo).
    base: usize,
    /// Total translatable units in the paper (or pending count on redo).
    paper_total: usize,
    /// Units to translate in this job and units finished so far.
    total: usize,
    done: usize,
    running: bool,
    /// Retranslating everything in the current style while the old text stays on screen.
    redo: bool,
    error: Option<String>,
    cancel: Arc<AtomicBool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveJob {
    pub id: String,
    pub title: String,
    pub mode: Mode,
    pub lang: Lang,
    pub done: usize,
    pub total: usize,
    pub redo: bool,
}

pub struct AppState {
    pub app_data: PathBuf,
    pub library: Library,
    /// Model settings and API keys, next to the library in the app data folder.
    pub llm: llm::Store,
    /// Zotero settings and API key, next to the library in the app data folder.
    pub zotero: zotero::Store,
    /// Keyed by paper id, mode and language; a translation and an easy explanation, or two
    /// languages, can run at once.
    pub(crate) jobs: Mutex<HashMap<(String, Mode, Lang), Job>>,
}

impl AppState {
    pub fn new(root: PathBuf) -> std::io::Result<Self> {
        let app_data = root
            .parent()
            .map(PathBuf::from)
            .unwrap_or_else(|| root.clone());
        // Initialize the encrypted local vault (mode 0600, zero macOS Keychain prompts)
        // and silently migrate any legacy plaintext secret files into it.
        crate::keychain::init(&app_data);
        crate::prompts::init(&app_data);
        crate::usage::init(&app_data);
        Ok(Self {
            library: Library::open(root)?,
            llm: llm::Store::new(&app_data),
            zotero: zotero::Store::new(&app_data),
            app_data,
            jobs: Mutex::new(HashMap::new()),
        })
    }

    /// The model backend chosen in Model settings for a kind of work (see [`llm::ROLES`]).
    pub fn backend(&self, role: &str) -> Result<llm::Backend, String> {
        llm::backend(&self.llm.settings().for_role(role), &self.llm)
    }

    /// The translation jobs. A worker that panicked while holding the lock must not take every
    /// later status, start or cancel call down with it, so a poisoned lock is recovered.
    pub(crate) fn jobs(&self) -> std::sync::MutexGuard<'_, HashMap<(String, Mode, Lang), Job>> {
        self.jobs.held()
    }

    pub fn cancel_all(&self) {
        for job in self.jobs().values() {
            job.cancel.store(true, Ordering::Relaxed);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub total: usize,
    pub done: usize,
    pub running: bool,
    pub error: Option<String>,
    pub redo: bool,
    /// The saved translation was written in an older style and can be redone (Korean only).
    pub outdated: bool,
    /// Unit id → translated sentences.
    pub units: HashMap<u32, Vec<String>>,
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| "The task stopped unexpectedly".to_string())?
}

/// Translation target languages, in display order.
#[tauri::command]
pub fn languages() -> Vec<LangInfo> {
    lang::all()
}

#[tauri::command]
pub async fn library_list(state: State<'_, Arc<AppState>>) -> Result<Vec<Meta>, String> {
    let state = state.inner().clone();
    blocking(move || Ok(state.library.list())).await
}

#[tauri::command]
pub async fn library_get(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    let state = state.inner().clone();
    blocking(move || state.library.doc_json(&id).map(tauri::ipc::Response::new)).await
}

/// Tells whether a paper the window already holds is still the saved one.
#[tauri::command]
pub async fn library_stamp(state: State<'_, Arc<AppState>>, id: String) -> Result<String, String> {
    let state = state.inner().clone();
    blocking(move || state.library.doc_stamp(&id)).await
}

#[tauri::command]
pub fn library_folders(state: State<'_, Arc<AppState>>) -> Vec<Folder> {
    state.library.folders()
}

#[tauri::command]
pub fn library_set_folders(
    state: State<'_, Arc<AppState>>,
    folders: Vec<Folder>,
) -> Result<Vec<Folder>, String> {
    state.library.set_folders(folders)
}

/// Marks a paper read (the check in the sidebar) or not.
#[tauri::command]
pub fn library_set_read(
    state: State<'_, Arc<AppState>>,
    id: String,
    read: bool,
) -> Result<Meta, String> {
    state.library.set_read(&id, read)
}

/// Stops the translations of a paper that is going away.
fn cancel_jobs(state: &AppState, id: &str) {
    state.jobs().retain(|(doc, _, _), job| {
        if doc == id {
            job.cancel.store(true, Ordering::Relaxed);
        }
        doc != id
    });
}

/// Tells every window that opened copies became a Zotero paper, so their tabs follow.
fn paper_moved(app: &tauri::AppHandle, state: &AppState, added: &zotero::Added) {
    if added.moved.is_empty() {
        return;
    }
    added.moved.iter().for_each(|id| cancel_jobs(state, id));
    satellite::follow(&added.moved, &added.meta.id);
    let _ = tauri::Emitter::emit(app, "paper-moved", added);
}

/// Does what may remove papers from this Mac, and tells every window which ones are gone, so that none
/// keeps showing one.
fn removing<T>(app: &tauri::AppHandle, state: &AppState, work: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let ids = || state.library.list().into_iter().map(|m| m.id).collect::<std::collections::HashSet<_>>();
    let before = ids();
    let done = work();
    let after = ids();
    let gone: Vec<&String> = before.iter().filter(|id| !after.contains(*id) && state.library.current_id(id) == **id).collect();
    if !gone.is_empty() {
        gone.iter().for_each(|id| cancel_jobs(state, id));
        let _ = tauri::Emitter::emit(app, "papers-gone", &gone);
    }
    done
}

#[tauri::command(async)]
pub fn library_remove(app: tauri::AppHandle, state: State<'_, Arc<AppState>>, id: String) -> Result<(), String> {
    cancel_jobs(&state, &id);
    removing(&app, &state, || state.library.remove(&id))
}

#[tauri::command]
/// Opens a paper from an arXiv ID or link, or from another site's paper link or DOI (see `link`).
/// It is only read here (a local copy the cache settings can clear) unless `add_to_zotero` is set
/// and Zotero is configured: then the paper (and its PDF) goes into Zotero first so it stays synced.
pub async fn open_arxiv(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    input: String,
    collection: Option<String>,
    collections: Option<Vec<String>>,
    add_to_zotero: Option<bool>,
    pdf_first: Option<bool>,
    title: Option<String>,
) -> Result<Meta, String> {
    if arxiv::parse_id(&input).is_none() && !crate::link::looks_like(&input) {
        return Err("Enter an arXiv ID or arxiv.org link (for example 1706.03762)".to_string());
    }
    let mut cols: Vec<String> = collections.unwrap_or_default();
    if let Some(c) = collection {
        if !c.is_empty() && !cols.contains(&c) {
            cols.push(c);
        }
    }
    let state = state.inner().clone();
    blocking(move || {
        if add_to_zotero.unwrap_or(false) && state.zotero.is_configured() {
            let added = zotero::add_arxiv_to_zotero(&state.library, &state.zotero, &input, &cols)?;
            paper_moved(&app, &state, &added);
            return Ok(added.meta);
        }
        if let Some(id) = arxiv::parse_id(&input).filter(|_| pdf_first.unwrap_or(false)) {
            if let Some(meta) = arxiv::open_pdf_first(&state.library, &id, title.as_deref()) {
                return Ok(meta);
            }
        }
        let doc = crate::link::fetch(&input)?;
        storage::save_read(&state.library, &doc)
    })
    .await
}

#[tauri::command]
pub async fn arxiv_papers(
    query: String,
    tags: Vec<String>,
    relevance: bool,
    start: usize,
    daily: bool,
) -> Result<search::AiPage, String> {
    blocking(move || search::ai_papers(&query, &tags, relevance, start, daily)).await
}

/// Whether the chosen model backend can run (installed, logged in, key and model set).
#[tauri::command]
pub async fn llm_status(state: State<'_, Arc<AppState>>, role: Option<String>) -> Result<llm::Status, String> {
    let state = state.inner().clone();
    blocking(move || Ok(llm::status(&settings_for(&state, &role), &state.llm))).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetInfo {
    id: &'static str,
    name: &'static str,
    base: &'static str,
    needs_key: bool,
    model: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmSettings {
    settings: llm::Settings,
    presets: Vec<PresetInfo>,
    /// Last four characters of each saved key, by slot. The keys themselves never leave Rust.
    key_hints: HashMap<String, String>,
}

/// The status of the main choice (under `""`) and of every role with a model of its own. Without
/// `check` only what the settings say: no CLI is started to ask whether it is logged in.
#[tauri::command]
pub async fn llm_statuses(state: State<'_, Arc<AppState>>, check: bool) -> Result<HashMap<String, llm::Status>, String> {
    let state = state.inner().clone();
    blocking(move || {
        let s = state.llm.settings();
        let roles = std::iter::once(String::new()).chain(s.roles.keys().cloned());
        Ok(roles.map(|r| (r.clone(), llm::status_of(&s.for_role(&r), &state.llm, check))).collect())
    })
    .await
}

/// The settings as `role` uses them; those of the main choice without one.
fn settings_for(state: &AppState, role: &Option<String>) -> llm::Settings {
    state.llm.settings().for_role(role.as_deref().unwrap_or(""))
}

fn llm_settings_now(state: &AppState) -> LlmSettings {
    LlmSettings {
        settings: state.llm.settings(),
        presets: llm::PRESETS
            .iter()
            .map(|p| PresetInfo {
                id: p.id,
                name: p.name,
                base: p.base,
                needs_key: p.needs_key,
                model: p.model,
            })
            .collect(),
        key_hints: state.llm.key_hints(),
    }
}

#[tauri::command(async)]
pub fn llm_settings(state: State<'_, Arc<AppState>>) -> LlmSettings {
    llm_settings_now(&state)
}

#[tauri::command]
pub fn llm_set_settings(
    state: State<'_, Arc<AppState>>,
    settings: llm::Settings,
) -> Result<LlmSettings, String> {
    // A key saved for one custom address must not follow the user to another host.
    let host = |u: &str| {
        reqwest::Url::parse(u.trim())
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
    };
    if host(&state.llm.settings().base_url) != host(&settings.base_url) {
        state.llm.set_key("openai:custom", None)?;
    }
    // Keep backups that name a real slot, once each.
    let mut settings = settings;
    let mut seen = std::collections::HashSet::new();
    let backups = std::mem::take(&mut settings.backups);
    settings.backups = backups
        .into_iter()
        .filter(|slot| settings.with_slot(slot).is_some() && seen.insert(slot.clone()))
        .collect();
    let mut roles = std::mem::take(&mut settings.roles);
    roles.retain(|role, c| llm::ROLES.contains(&role.as_str()) && settings.with_slot(&c.slot).is_some());
    settings.roles = roles;
    state.llm.save_settings(&settings)?;
    state.llm.reset_switch();
    Ok(llm_settings_now(&state))
}

/// The backup answering calls for now, if the chosen backend stopped. Cheap: no CLI checks.
#[tauri::command(async)]
pub fn llm_backup(state: State<'_, Arc<AppState>>, role: Option<String>) -> Option<llm::Backup> {
    state.llm.serving(&settings_for(&state, &role))
}

/// Saves (or with an empty `key`, removes) the API key of the current choice.
#[tauri::command]
pub fn llm_set_key(state: State<'_, Arc<AppState>>, key: String, role: Option<String>) -> Result<LlmSettings, String> {
    let slot = settings_for(&state, &role).slot();
    state
        .llm
        .set_key(&slot, Some(key.as_str()).filter(|k| !k.trim().is_empty()))?;
    Ok(llm_settings_now(&state))
}

/// Models the current API endpoint lists. Empty for the CLIs.
#[tauri::command]
pub async fn llm_models(state: State<'_, Arc<AppState>>, role: Option<String>) -> Result<Vec<llm::ModelOption>, String> {
    let state = state.inner().clone();
    blocking(move || llm::models(&settings_for(&state, &role), &state.llm)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmTest {
    reply: String,
    ms: u128,
}

/// One tiny call through the chosen backend (never a backup), to check the whole path works.
#[tauri::command]
pub async fn llm_test(state: State<'_, Arc<AppState>>, role: Option<String>) -> Result<LlmTest, String> {
    let state = state.inner().clone();
    blocking(move || {
        let backend = llm::backend_one(&settings_for(&state, &role), &state.llm)?;
        let started = std::time::Instant::now();
        let reply = backend.complete(
            "Reply with the single word OK.",
            "Say OK.",
            &AtomicBool::new(false),
        )?;
        Ok(LlmTest {
            reply: reply.trim().chars().take(60).collect(),
            ms: started.elapsed().as_millis(),
        })
    })
    .await
}

/// AI paper finder: the model plans arXiv searches for the request, then picks from real
/// results. The reply and reasons are written in `lang`.
#[tauri::command]
pub async fn ai_recommend(
    state: State<'_, Arc<AppState>>,
    request: String,
    history: Vec<recommend::Turn>,
    lang: Lang,
) -> Result<recommend::Answer, String> {
    let state = state.inner().clone();
    blocking(move || {
        let _usage = crate::usage::scope(None, "search");
        recommend::recommend(&state.backend("research")?, &request, &history, lang)
    })
    .await
}

#[derive(Serialize)]
pub struct AskReply {
    pub reply: String,
}

/// Streamed to the frontend while Claude writes an answer.
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AskEvent {
    Delta { text: String },
}

/// Answers a question about the open paper (`doc_id`), optionally about a selected passage,
/// in `lang`. Pieces of the answer arrive on `on_event` as they are written; the full answer is
/// returned.
/// Boils an answer down to a short note to keep with the paper.
#[tauri::command]
pub async fn answer_note(
    state: State<'_, Arc<AppState>>,
    doc_id: Option<String>,
    passage: String,
    before: String,
    question: String,
    answer: String,
    lang: Lang,
) -> Result<ask::AnswerNote, String> {
    let state = state.inner().clone();
    blocking(move || {
        let _usage = crate::usage::scope(doc_id.as_deref(), "note");
        ask::note(&state.backend("ask")?, &passage, &before, &question, &answer, lang)
    })
    .await
}

/// A quick translation of a word or short passage selected in the reader, read in its sentence.
#[tauri::command]
pub async fn gloss_selection(
    state: State<'_, Arc<AppState>>,
    text: String,
    context: String,
    lang: Lang,
) -> Result<ask::Gloss, String> {
    let state = state.inner().clone();
    blocking(move || {
        let _usage = crate::usage::scope(None, "gloss");
        ask::gloss(&state.backend("ask")?, &text, &context, lang)
    })
    .await
}

#[tauri::command]
pub async fn ask_claude(
    state: State<'_, Arc<AppState>>,
    question: String,
    quote: Option<String>,
    doc_id: Option<String>,
    history: Vec<recommend::Turn>,
    lang: Lang,
    images: Option<Vec<String>>,
    request: Option<String>,
    on_event: tauri::ipc::Channel<AskEvent>,
) -> Result<AskReply, String> {
    let state = state.inner().clone();
    let running = ask::Running::start(request);
    blocking(move || {
        let _usage = crate::usage::scope(doc_id.as_deref(), "ask");
        // Figures the question is about, as data URLs; at most a few, raster formats only.
        let images: Vec<crate::llm::ImageInput> = images
            .unwrap_or_default()
            .iter()
            .filter_map(|u| crate::llm::ImageInput::from_data_url(u))
            .take(4)
            .collect();
        ask_paper_stream(
            &state,
            &question,
            quote.as_deref(),
            doc_id.as_deref(),
            &history,
            lang,
            &images,
            running.cancel(),
            |d| {
                let _ = on_event.send(AskEvent::Delta {
                    text: d.to_string(),
                });
            },
        )
    })
    .await
}

/// Has the AI read an equation that the PDF gave only as a picture, and keeps the result with the
/// paper so it is asked once.
#[tauri::command]
pub async fn equation_tex(state: State<'_, Arc<AppState>>, doc_id: String, block: usize) -> Result<Vec<String>, String> {
    let state = state.inner().clone();
    blocking(move || {
        let doc = state.library.doc(&doc_id)?;
        let Some(model::Block::Equation { tex, image, read }) = doc.blocks.get(block) else {
            return Err("There is no equation here anymore. Open the paper again".into());
        };
        let Some(image) = image.as_ref().filter(|_| !read) else {
            return Ok(tex.clone());
        };
        let picture = crate::llm::ImageInput::from_data_url(image).ok_or("Couldn't read the picture of this equation")?;
        let _usage = crate::usage::scope(Some(&doc_id), "equation");
        let lines = vec![ask::read_equation(&state.backend("ask")?, &picture, &tex.join(" "), &AtomicBool::new(false))?];
        state.library.set_equation_tex(&doc_id, block, image, &lines)?;
        Ok(lines)
    })
    .await
}

/// The saved reading guide of a paper, pointed at its text as it is now.
#[tauri::command]
pub async fn guide_get(state: State<'_, Arc<AppState>>, doc_id: String, lang: Lang) -> Result<Option<crate::guide::Guide>, String> {
    let state = state.inner().clone();
    blocking(move || {
        let Some(guide) = state.library.guide(&doc_id, lang) else { return Ok(None) };
        Ok(Some(crate::guide::fit(guide, &*state.library.doc(&doc_id)?)))
    })
    .await
}

/// Has the AI read the paper and pick the sentences that carry it. `ask_stop` ends it.
#[tauri::command]
pub async fn guide_make(state: State<'_, Arc<AppState>>, doc_id: String, lang: Lang, request: String) -> Result<crate::guide::Guide, String> {
    let state = state.inner().clone();
    let running = ask::Running::start(Some(request));
    blocking(move || {
        let doc = state.library.doc(&doc_id)?;
        let _usage = crate::usage::scope(Some(&doc_id), "guide");
        let guide = crate::guide::make(&state.backend("guide")?, &doc, lang, running.cancel())?;
        state.library.set_guide(&doc_id, lang, &guide)?;
        Ok(guide)
    })
    .await
}

// ---- Distill, and the mind map it is opened from ----

/// What the reader distilled of a paper, its comments pointed at the paper as it is now.
#[tauri::command]
pub async fn distill_get(state: State<'_, Arc<AppState>>, doc_id: String) -> Result<distill::Distill, String> {
    let state = state.inner().clone();
    blocking(move || {
        let id = state.library.current_id(&doc_id);
        let d = distill_note::together(&state.library, &id).unwrap_or_else(|_| state.library.distill(&id));
        Ok(match state.library.doc(&id) {
            Ok(doc) => distill::fit_comments(d, &doc),
            Err(_) => d,
        })
    })
    .await
}

#[tauri::command]
pub async fn distill_save(state: State<'_, Arc<AppState>>, doc_id: String, distill: distill::Distill) -> Result<distill::Distill, String> {
    let state = state.inner().clone();
    blocking(move || {
        let id = state.library.current_id(&doc_id);
        // Its name stays with it: the paper's own files may go.
        let title = state.library.meta(&id).map(|m| m.title).unwrap_or_else(|| distill.title.clone());
        distill_note::save(&state.library, &id, distill::Distill { title, ..distill })
    })
    .await
}

/// What the AI distilled of the paper. The window keeps it back until the reader has written theirs.
#[tauri::command]
pub async fn distilled_get(state: State<'_, Arc<AppState>>, doc_id: String, lang: Lang) -> Result<Option<distill::Written>, String> {
    let state = state.inner().clone();
    blocking(move || {
        let doc_id = state.library.current_id(&doc_id);
        let Some(w) = state.library.distilled(&doc_id, lang) else { return Ok(None) };
        Ok(Some(distill::fit(w, &*state.library.doc(&doc_id)?)))
    })
    .await
}

/// Has the AI distill the paper, with what the reader marked and noted in it. `ask_stop` ends it.
#[tauri::command]
pub async fn distilled_make(state: State<'_, Arc<AppState>>, doc_id: String, lang: Lang, request: String) -> Result<distill::Written, String> {
    let state = state.inner().clone();
    let running = ask::Running::start(Some(request));
    blocking(move || {
        let doc_id = state.library.current_id(&doc_id);
        let doc = state.library.doc(&doc_id)?;
        let _usage = crate::usage::scope(Some(&doc_id), "distill");
        let marks: Vec<String> = state.library.annotations(&doc_id).into_iter().filter_map(|a| (!a.text.trim().is_empty() || !a.comment.trim().is_empty()).then(|| if a.comment.trim().is_empty() { a.text } else { format!("{} (Note: {})", a.text, a.comment) })).collect();
        let written = distill::write(&state.backend("guide")?, &doc, &marks, lang, running.cancel())?;
        state.library.set_distilled(&doc_id, lang, &written)?;
        Ok(written)
    })
    .await
}

/// Holds what the reader wrote against the paper. `ask_stop` ends it.
#[tauri::command]
pub async fn distill_compare(state: State<'_, Arc<AppState>>, doc_id: String, text: String, lang: Lang, request: String) -> Result<Vec<distill::Comment>, String> {
    let state = state.inner().clone();
    let running = ask::Running::start(Some(request));
    blocking(move || {
        let doc_id = state.library.current_id(&doc_id);
        let doc = state.library.doc(&doc_id)?;
        let _usage = crate::usage::scope(Some(&doc_id), "distill");
        let written = state.library.distilled(&doc_id, lang).ok_or("The AI has not read the paper yet")?;
        distill::compare(&state.backend("guide")?, &doc, &zotero::without_pictures(&text), &written, lang, running.cancel())
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapNode {
    #[serde(flatten)]
    node: mindmap::Node,
    /// The paper in the library.
    doc_id: Option<String>,
    /// What the reader distilled of it.
    distill: Option<String>,
}
#[derive(Serialize)]
pub struct MapView {
    nodes: Vec<MapNode>,
    links: Vec<mindmap::Link>,
}

/// The papers of the library by title and by arXiv ID, to find those of the map.
struct Shelf {
    papers: Vec<(Meta, String)>,
    by: mindmap::Finder<String>,
    distills: HashMap<String, distill::Distill>,
    /// Those whose paper may be gone from the library.
    distilled: mindmap::Finder<String>,
}
impl Shelf {
    fn of(state: &AppState) -> Self {
        let papers: Vec<(Meta, String)> = state.library.list().into_iter().map(|m| (m.clone(), arxiv_of(&m))).collect();
        let distills: HashMap<String, distill::Distill> = state.library.distills().into_iter().collect();
        let (mut by, mut distilled) = (mindmap::Finder::default(), mindmap::Finder::default());
        papers.iter().for_each(|(m, arxiv)| by.add(&m.title, arxiv, m.id.clone()));
        distills.iter().for_each(|(id, d)| distilled.add(&d.title, "", id.clone()));
        Self { papers, by, distills, distilled }
    }
    /// Of several copies, the one something was distilled of.
    fn doc(&self, n: &mindmap::Node) -> Option<String> {
        let found = self.by.all(&n.title, &n.arxiv);
        found.iter().find(|id| self.distills.contains_key(*id)).or(found.first()).cloned()
    }
    /// It was opened here once, or distilled.
    fn knows(&self, n: &mindmap::Node) -> bool {
        self.doc(n).is_some() || self.distill(n).is_some()
    }
    /// What was distilled of it, also when the paper itself is no longer in the library.
    fn distill(&self, n: &mindmap::Node) -> Option<String> {
        let here = self.doc(n).and_then(|id| self.distills.get(&id));
        here.or_else(|| self.distills.get(&self.distilled.first(&n.title, "")?)).map(|d| d.text.clone())
    }
}
fn arxiv_of(m: &Meta) -> String {
    m.id.strip_prefix("arxiv-").map(|id| search::strip_version(&id.replace('_', "/")).to_string()).unwrap_or_default()
}

/// Roadmaps the map does not have yet go into it, those made anew in place of the old.
fn merge_roadmaps(state: &AppState, shelf: &Shelf, lang: Lang, only: Option<&str>) -> Result<(), String> {
    let mut maps = state.library.list_roadmaps(lang);
    maps.retain(|(id, _)| only.is_none_or(|o| o == id));
    // Of two copies of a paper, the later roadmap counts.
    maps.sort_by_key(|(_, r)| r.created_at);
    mindmap::edit(&state.app_data, |map| {
        for (id, r) in &maps {
            if let Some((m, arxiv)) = shelf.papers.iter().find(|(m, _)| m.id == *id) {
                map.merge(id, &m.title, arxiv, r, &|n| shelf.knows(n));
            }
        }
    })
}

#[tauri::command]
pub async fn mindmap_get(state: State<'_, Arc<AppState>>, lang: Lang) -> Result<MapView, String> {
    let state = state.inner().clone();
    blocking(move || {
        let shelf = Shelf::of(&state);
        merge_roadmaps(&state, &shelf, lang, None)?;
        // A paper something was distilled of is on the map, roadmap or not.
        let arxiv: HashMap<&str, &str> = shelf.papers.iter().map(|(p, a)| (p.id.as_str(), a.as_str())).collect();
        let papers = shelf.distills.iter().map(|(id, d)| (mindmap::Paper { title: &d.title, arxiv: arxiv.get(id.as_str()).copied().unwrap_or_default(), year: None }, d.updated_at / 1000));
        mindmap::edit(&state.app_data, |m| m.put_all(papers))?;
        let map = mindmap::read(&state.app_data);
        let links = map.shown_links();
        let nodes = map
            .nodes
            .into_iter()
            .map(|node| {
                let doc_id = shelf.doc(&node);
                MapNode { distill: shelf.distill(&node), node, doc_id }
            })
            .collect();
        Ok(MapView { nodes, links })
    })
    .await
}

#[tauri::command]
pub async fn mindmap_change(state: State<'_, Arc<AppState>>, change: mindmap::Change) -> Result<mindmap::Taken, String> {
    let state = state.inner().clone();
    blocking(move || {
        let shelf = Shelf::of(&state);
        mindmap::edit(&state.app_data, |m| m.change(change, &|n| shelf.knows(n)))
    })
    .await
}

/// Has the AI link a paper's new roadmap to what is on the map or, without a paper, the groups that stand apart.
#[tauri::command]
pub async fn mindmap_connect(state: State<'_, Arc<AppState>>, doc_id: Option<String>, lang: Lang, request: String) -> Result<usize, String> {
    let state = state.inner().clone();
    let running = ask::Running::start(Some(request));
    blocking(move || {
        let shelf = Shelf::of(&state);
        merge_roadmaps(&state, &shelf, lang, doc_id.as_deref())?;
        // Also what joined the map before the AI could be asked, or when it did not answer.
        let new = doc_id.as_ref().map(|id| mindmap::read(&state.app_data).fresh(id)).unwrap_or_default();
        if doc_id.is_some() && new.is_empty() {
            return Ok(0);
        }
        let _usage = crate::usage::scope(doc_id.as_deref(), "mindmap");
        let about = |n: &mindmap::Node| shelf.distill(n).unwrap_or_default();
        let links = mindmap::connect(&state.app_data, &state.backend("guide")?, &new, about, lang, running.cancel())?;
        if let Some(id) = &doc_id {
            mindmap::edit(&state.app_data, |m| m.seen(id))?;
        }
        Ok(links)
    })
    .await
}

/// The saved links between a paper and its code, pointed at the paper's text as it is now.
#[tauri::command]
pub async fn code_get(state: State<'_, Arc<AppState>>, doc_id: String, lang: Lang) -> Result<Option<crate::codelink::CodeMap>, String> {
    let state = state.inner().clone();
    blocking(move || {
        let Some(map) = state.library.code(&doc_id, lang) else { return Ok(None) };
        Ok(Some(crate::codelink::fit(map, &*state.library.doc(&doc_id)?)))
    })
    .await
}

/// The repository a paper was linked to, at the commit that was read. Downloaded again when it isn't
/// saved: a map made by an earlier version has only the files its links are in.
fn code_repo(state: &AppState, doc_id: &str, map: &crate::codelink::CodeMap, cancel: &AtomicBool) -> Result<Arc<coderepo::Repo>, String> {
    if let Some(repo) = coderepo::remembered(&map.repo, &map.commit) {
        return Ok(repo);
    }
    let saved = state.library.repo(doc_id).filter(|r| r.name == map.repo && r.commit == map.commit);
    let repo = match saved {
        Some(r) => r,
        None => {
            let at = if map.commit.is_empty() { "HEAD" } else { &map.commit };
            let mut r = coderepo::download(&map.repo, at, cancel)?;
            r.commit = map.commit.clone();
            state.library.set_repo(doc_id, &r)?;
            r
        }
    };
    let repo = Arc::new(repo);
    coderepo::remember(repo.clone());
    Ok(repo)
}

fn code_map(state: &AppState, doc_id: &str, lang: Lang) -> Result<crate::codelink::CodeMap, String> {
    let map = state.library.code(doc_id, lang).ok_or("The code links are gone. Link the code again")?;
    Ok(crate::codelink::fit(map, &*state.library.doc(doc_id)?))
}

/// Reads the paper's repository and links its functions to the paper. Says over `on_step`
/// what it is doing (`download`, `pair`, `read`, `settings`); `ask_stop` ends it.
#[tauri::command]
pub async fn code_make(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    repo: String,
    lang: Lang,
    request: String,
    on_step: tauri::ipc::Channel<String>,
) -> Result<crate::codelink::CodeMap, String> {
    let state = state.inner().clone();
    let running = ask::Running::start(Some(request));
    blocking(move || {
        let doc = state.library.doc(&doc_id)?;
        let _usage = crate::usage::scope(Some(&doc_id), "code");
        let step = |s: &str| {
            let _ = on_step.send(s.to_string());
        };
        let (name, at) = crate::codelink::address(&repo)?;
        let backend = state.backend("code")?;
        step("download");
        let repo = coderepo::download(&name, &at, running.cancel())?;
        let map = crate::codelink::make(&backend, &doc, &repo, lang, running.cancel(), step)?;
        state.library.set_code(&doc_id, lang, &map)?;
        state.library.set_repo(&doc_id, &repo)?;
        coderepo::remember(Arc::new(repo));
        Ok(map)
    })
    .await
}

/// Looks for the paper's repository: in the paper, on its project page, then on the web with the AI.
/// Says over `on_step` where it is looking (`paper`, `project`, `web`); `ask_stop` ends it.
#[tauri::command]
pub async fn code_search_repo(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    lang: Lang,
    web_only: bool,
    request: String,
    on_step: tauri::ipc::Channel<String>,
) -> Result<crate::codefind::Search, String> {
    let state = state.inner().clone();
    let running = ask::Running::start(Some(request));
    blocking(move || {
        let _usage = crate::usage::scope(Some(&doc_id), "code");
        let doc = state.library.doc(&doc_id)?;
        crate::codefind::find(|| state.backend("code"), &doc, lang, web_only, running.cancel(), |s| {
            let _ = on_step.send(s.to_string());
        })
    })
    .await
}

/// Finds the code of one passage (`12:0`, or `b:40` for an equation) and adds it to the links.
#[tauri::command]
pub async fn code_find(state: State<'_, Arc<AppState>>, doc_id: String, key: String, lang: Lang, request: String) -> Result<crate::codelink::CodeMap, String> {
    let state = state.inner().clone();
    let running = ask::Running::start(Some(request));
    blocking(move || {
        let _usage = crate::usage::scope(Some(&doc_id), "code");
        let doc = state.library.doc(&doc_id)?;
        let repo = code_repo(&state, &doc_id, &code_map(&state, &doc_id, lang)?, running.cancel())?;
        let link = crate::codelink::find(&state.backend("code")?, &doc, &repo, &key, lang, running.cancel())?;
        let map = state.library.change_code(&doc_id, lang, |m| {
            // The link's place is one in the paper as it is now.
            *m = crate::codelink::fit(m.clone(), &doc);
            crate::codelink::add(m, link, &doc, &repo);
        })?;
        Ok(crate::codelink::fit(map, &doc))
    })
    .await
}

/// Explains the function a link points into, a few lines at a time, and keeps it with the link.
#[tauri::command]
pub async fn code_walk(state: State<'_, Arc<AppState>>, doc_id: String, key: String, lang: Lang, request: String) -> Result<crate::codelink::CodeMap, String> {
    let state = state.inner().clone();
    let running = ask::Running::start(Some(request));
    blocking(move || {
        let _usage = crate::usage::scope(Some(&doc_id), "code");
        let doc = state.library.doc(&doc_id)?;
        let map = code_map(&state, &doc_id, lang)?;
        let steps = crate::codelink::walk(&state.backend("code")?, &doc, &map, &key, lang, running.cancel())?;
        let at = map.links.iter().find(|l| l.at.key == key).map(|l| (l.at.text.clone(), l.path.clone(), l.from));
        let map = state.library.change_code(&doc_id, lang, |m| {
            if let Some(l) = m.links.iter_mut().find(|l| at.as_ref().is_some_and(|(t, p, f)| *t == l.at.text && *p == l.path && *f == l.from)) {
                l.walk = steps;
            }
        })?;
        Ok(crate::codelink::fit(map, &doc))
    })
    .await
}

/// The files and functions of the paper's repository.
#[tauri::command]
pub async fn code_tree(state: State<'_, Arc<AppState>>, doc_id: String, lang: Lang) -> Result<coderepo::Tree, String> {
    let state = state.inner().clone();
    blocking(move || Ok(coderepo::tree(&*code_repo(&state, &doc_id, &code_map(&state, &doc_id, lang)?, &AtomicBool::new(false))?))).await
}

#[tauri::command]
pub async fn code_file(state: State<'_, Arc<AppState>>, doc_id: String, lang: Lang, path: String) -> Result<String, String> {
    let state = state.inner().clone();
    blocking(move || {
        let repo = code_repo(&state, &doc_id, &code_map(&state, &doc_id, lang)?, &AtomicBool::new(false))?;
        repo.files.get(&path).cloned().ok_or_else(|| "This file isn't in the repository".to_string())
    })
    .await
}

/// Lines of the repository with `query`; `whole` finds only that name.
#[tauri::command]
pub async fn code_search(state: State<'_, Arc<AppState>>, doc_id: String, lang: Lang, query: String, whole: bool) -> Result<Vec<coderepo::Found>, String> {
    let state = state.inner().clone();
    blocking(move || Ok(coderepo::search(&*code_repo(&state, &doc_id, &code_map(&state, &doc_id, lang)?, &AtomicBool::new(false))?, &query, whole))).await
}

/// What a bibliography entry points at, looked up in OpenAlex. Null when nothing matches for sure.
#[tauri::command]
pub async fn reference_card(entry: String) -> Result<Option<crate::refcard::RefCard>, String> {
    blocking(move || crate::refcard::look_up(&entry)).await
}

/// Stops an answer that is being written: `request` is the id it was asked with.
#[tauri::command]
pub fn ask_stop(request: String) {
    ask::stop(&request);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryAskReply {
    pub reply: String,
    pub sources: Vec<ask::LibraryExcerpt>,
}

/// Opt-in library Q&A: retrieves a few passages across all saved papers with the local hybrid
/// search, then asks the model to answer only from them, citing them by number.
#[tauri::command]
pub async fn library_ask(
    state: State<'_, Arc<AppState>>,
    question: String,
    history: Vec<recommend::Turn>,
    lang: Lang,
    request: Option<String>,
    on_event: tauri::ipc::Channel<AskEvent>,
) -> Result<LibraryAskReply, String> {
    let state = state.inner().clone();
    let running = ask::Running::start(request);
    blocking(move || {
        let _usage = crate::usage::scope(None, "library");
        let sources = library_excerpts(&state, &question, lang);
        let backend = state.backend("ask")?;
        let reply = ask::ask_library_stream(&backend, &sources, &question, &history, lang, running.cancel(), |d| {
            let _ = on_event.send(AskEvent::Delta { text: d.to_string() });
        })?;
        Ok(LibraryAskReply { reply, sources })
    })
    .await
}

/// The passages a library question is answered from: best hybrid-search hits, widened to their
/// whole paragraph, at most three per paper and `ask::LIBRARY_CHARS` in all.
fn library_excerpts(state: &AppState, question: &str, lang: Lang) -> Vec<ask::LibraryExcerpt> {
    let hits = crate::hybrid::search_hybrid(&state.library, question, lang, 40);
    let mut docs: HashMap<String, Option<Arc<Doc>>> = HashMap::new();
    let mut per_doc: HashMap<String, usize> = HashMap::new();
    let mut seen: std::collections::HashSet<(String, Option<u32>)> = std::collections::HashSet::new();
    let mut out: Vec<ask::LibraryExcerpt> = Vec::new();
    let mut total = 0usize;
    for h in hits {
        if out.len() >= ask::LIBRARY_EXCERPTS || total >= ask::LIBRARY_CHARS {
            break;
        }
        if h.match_kind == "title" {
            continue;
        }
        let n_doc = per_doc.entry(h.doc_id.clone()).or_insert(0);
        if *n_doc >= 3 || !seen.insert((h.doc_id.clone(), h.unit_id)) {
            continue;
        }
        let paragraph = h.unit_id.and_then(|u| {
            docs.entry(h.doc_id.clone())
                .or_insert_with(|| state.library.doc(&h.doc_id).ok())
                .as_ref()
                .and_then(|d| ask::unit_paragraph(d, u))
        });
        let text = ask::clip_chars(paragraph.as_deref().unwrap_or(&h.snippet), 1_100);
        if text.trim().len() < 30 {
            continue;
        }
        *n_doc += 1;
        total += text.chars().count();
        out.push(ask::LibraryExcerpt {
            n: out.len() + 1,
            doc_id: h.doc_id,
            title: h.title,
            unit_id: h.unit_id,
            sentence_index: h.sentence_index,
            text,
        });
    }
    out
}

pub fn ask_paper(
    state: &Arc<AppState>,
    question: &str,
    quote: Option<&str>,
    doc_id: Option<&str>,
    history: &[recommend::Turn],
    lang: Lang,
) -> Result<AskReply, String> {
    ask_paper_stream(state, question, quote, doc_id, history, lang, &[], &AtomicBool::new(false), |_| {})
}

fn paper_annotation_snippets(state: &AppState, doc_id: &str) -> Vec<String> {
    let mut out: Vec<String> = state
        .library
        .annotations(doc_id)
        .into_iter()
        .filter_map(|a| {
            let s = if a.comment.is_empty() {
                a.text
            } else if a.text.is_empty() {
                a.comment
            } else {
                format!("{} (Note: {})", a.text, a.comment)
            };
            (!s.trim().is_empty()).then_some(s)
        })
        .collect();
    for n in zotero::load_local_notes(&state.library, doc_id) {
        if !n.markdown.trim().is_empty() {
            out.push(zotero::without_pictures(&n.markdown));
        }
    }
    out
}

pub fn ask_paper_stream(
    state: &Arc<AppState>,
    question: &str,
    quote: Option<&str>,
    doc_id: Option<&str>,
    history: &[recommend::Turn],
    lang: Lang,
    images: &[crate::llm::ImageInput],
    cancel: &AtomicBool,
    on_delta: impl FnMut(&str),
) -> Result<AskReply, String> {
    let doc = match doc_id {
        Some(id) => Some(
            state
                .library
                .doc(id)
                .map_err(|_| "Couldn't find the paper".to_string())?,
        ),
        None => None,
    };
    let ann = doc_id
        .map(|id| paper_annotation_snippets(state, id))
        .unwrap_or_default();
    let backend = state.backend("ask")?;
    let reply = ask::ask_stream(
        &backend,
        doc.as_deref(),
        question,
        quote,
        &ann,
        images,
        history,
        lang,
        cancel,
        on_delta,
    )?;
    Ok(AskReply { reply })
}

#[derive(Serialize)]
pub struct SummaryReply {
    pub reply: String,
    /// True when the summary came from disk instead of a new Claude call.
    pub saved: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "event", content = "data")]
pub enum RoadmapEvent {
    Step { step: roadmap::Step },
}

/// The reading roadmap around a saved paper in `lang`: the saved one unless `fresh`, else a new
/// one built from real citation data, with progress over `on_event`, then saved.
#[tauri::command]
pub async fn paper_roadmap(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    lang: Lang,
    fresh: bool,
    on_event: tauri::ipc::Channel<RoadmapEvent>,
) -> Result<roadmap::Roadmap, String> {
    let state = state.inner().clone();
    blocking(move || {
        if !fresh {
            if let Some(saved) = state.library.roadmap(&doc_id, lang) {
                return Ok(saved);
            }
        }
        let _usage = crate::usage::scope(Some(&doc_id), "roadmap");
        let doc = state.library.doc(&doc_id)?;
        let made = roadmap::build(&state.backend("guide")?, &doc, lang, |step| {
            let _ = on_event.send(RoadmapEvent::Step { step });
        })?;
        state.library.set_roadmap(&doc_id, lang, &made)?;
        Ok(made)
    })
    .await
}

/// The saved roadmap of a paper, if one was made in `lang`.
#[tauri::command(async)]
pub fn paper_roadmap_saved(state: State<'_, Arc<AppState>>, doc_id: String, lang: Lang) -> Option<roadmap::Roadmap> {
    state.library.roadmap(&doc_id, lang)
}

/// An explainer post about a saved paper in `lang`. Returns the saved one unless `fresh`;
/// a new one streams over `on_event` and is saved when done.
#[tauri::command]
pub async fn summarize_paper(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    fresh: bool,
    lang: Lang,
    request: Option<String>,
    on_event: tauri::ipc::Channel<AskEvent>,
) -> Result<SummaryReply, String> {
    let state = state.inner().clone();
    let running = ask::Running::start(request);
    blocking(move || {
        let _usage = crate::usage::scope(Some(&doc_id), "summary");
        summarize(&state, &doc_id, fresh, lang, running.cancel(), |d| {
            let _ = on_event.send(AskEvent::Delta {
                text: d.to_string(),
            });
        })
    })
    .await
}

pub fn summarize(
    state: &Arc<AppState>,
    doc_id: &str,
    fresh: bool,
    lang: Lang,
    cancel: &AtomicBool,
    on_delta: impl FnMut(&str),
) -> Result<SummaryReply, String> {
    if !fresh {
        if let Some(reply) = state.library.summary(doc_id, lang) {
            return Ok(SummaryReply { reply, saved: true });
        }
    }
    let doc = state
        .library
        .doc(doc_id)
        .map_err(|_| "Couldn't find the paper".to_string())?;
    let ann = paper_annotation_snippets(state, doc_id);
    let reply = ask::summarize_stream(&state.backend("guide")?, &doc, &ann, lang, cancel, on_delta)?;
    state.library.set_summary(doc_id, lang, &reply)?;
    Ok(SummaryReply {
        reply,
        saved: false,
    })
}

/// Current version and the newest GitHub release. Network errors mean "no update known".
#[tauri::command]
pub async fn update_check() -> Result<update::UpdateInfo, String> {
    blocking(update::check).await
}

/// Downloads the latest release, telling the percentage as it goes, and quits: a script waiting for
/// that puts the new app in this one's place and opens it.
#[tauri::command]
pub async fn update_install(app: tauri::AppHandle, on_progress: tauri::ipc::Channel<u32>) -> Result<(), String> {
    blocking(move || {
        let exe = std::env::current_exe().map_err(|_| "Couldn't find where the app is".to_string())?;
        update::install_latest(&exe, &std::env::temp_dir().join(update::LOG_NAME), &|percent| {
            let _ = on_progress.send(percent);
        })
    })
    .await?;
    // The reply reaches the window first.
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(300));
        app.exit(0);
    });
    Ok(())
}

/// Opens the paper's abstract page on arxiv.org in the default browser. Only arXiv IDs are accepted,
/// so the webview can never open an arbitrary URL.
#[tauri::command]
pub fn open_arxiv_page(app: tauri::AppHandle, id: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let id = arxiv::parse_id(&id).ok_or_else(|| "Not an arXiv ID".to_string())?;
    app.opener()
        .open_url(format!("https://arxiv.org/abs/{id}"), None::<&str>)
        .map_err(|_| "Couldn't open the browser".to_string())
}

/// Opens an external `http://`, `https://`, or `mailto:` link from a paper in the default browser.
#[tauri::command]
pub fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://")
        || trimmed.starts_with("http://")
        || trimmed.starts_with("mailto:"))
    {
        return Err("Unsupported link scheme".to_string());
    }
    app.opener()
        .open_url(trimmed.to_string(), None::<&str>)
        .map_err(|_| "Couldn't open the browser".to_string())
}

/// Opens the page where the user creates an API key for the chosen backend.
#[tauri::command]
pub fn llm_open_key_page(
    role: Option<String>,
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let page = settings_for(&state, &role)
        .key_page()
        .ok_or_else(|| "This service has no key page".to_string())?;
    app.opener()
        .open_url(page, None::<&str>)
        .map_err(|_| "Couldn't open the browser".to_string())
}

#[tauri::command]
pub async fn open_pdf(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    collection: Option<String>,
    collections: Option<Vec<String>>,
) -> Result<Option<Meta>, String> {
    use tauri_plugin_dialog::DialogExt;
    let mut cols: Vec<String> = collections.unwrap_or_default();
    if let Some(c) = collection {
        if !c.is_empty() && !cols.contains(&c) {
            cols.push(c);
        }
    }
    let state = state.inner().clone();
    blocking(move || {
        let Some(picked) = app
            .dialog()
            .file()
            .add_filter("PDF", &["pdf"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = picked
            .into_path()
            .map_err(|_| "Couldn't read the file path".to_string())?;
        let bytes = std::fs::read(&path).map_err(|_| "Couldn't read the file".to_string())?;
        let fallback_title = path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "PDF".into());
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "paper.pdf".into());
        if state.zotero.is_configured() {
            return zotero::add_pdf_to_zotero(
                &state.library,
                &state.zotero,
                &bytes,
                &name,
                &fallback_title,
                &cols,
            )
            .map(Some);
        }
        let (mut builder, map) = pdf::parse_with_map(&bytes)?;
        if builder.title.is_empty() {
            builder.title = fallback_title;
        }
        let doc = builder.finish(format!("pdf-{}", model::content_id(&bytes)), &name);
        let meta = storage::save_read(&state.library, &doc)?;
        let _ = state.library.save_pdf(&doc.id, &bytes);
        if let Some(m) = map {
            let _ = state.library.set_pdf_map(&doc.id, &m);
        }
        Ok(Some(meta))
    })
    .await
}

#[tauri::command]
pub fn translation_cancel(state: State<'_, Arc<AppState>>, id: String, mode: Mode, lang: Lang) {
    if let Some(job) = state.jobs().get(&(id, mode, lang)) {
        job.cancel.store(true, Ordering::Relaxed);
    }
}

/// Translates every unit that has no saved translation in `lang` yet.
#[tauri::command(async)]
pub fn translation_start(
    state: State<'_, Arc<AppState>>,
    id: String,
    mode: Mode,
    lang: Lang,
) -> Result<(), String> {
    start_translation(state.inner(), id, mode, lang, false)
}

/// Reloads document components (figures, math, inline HTML formatting) and then translates the
/// whole paper again with the currently selected model, replacing units as they arrive.
#[tauri::command]
pub async fn translation_redo(
    state: State<'_, Arc<AppState>>,
    id: String,
    mode: Option<Mode>,
    lang: Lang,
) -> Result<Doc, String> {
    let state = state.inner().clone();
    blocking(move || {
        let doc = match storage::reload_components(&state.library, &state.zotero, &id) {
            Ok(fresh) => fresh,
            Err(_) => state.library.doc(&id)?.as_ref().clone(),
        };
        start_translation(&state, id, mode.unwrap_or(Mode::Plain), lang, true)?;
        Ok(doc)
    })
    .await
}

#[tauri::command]
pub async fn translation_status(
    state: State<'_, Arc<AppState>>,
    id: String,
    mode: Mode,
    lang: Lang,
) -> Result<Status, String> {
    let state = state.inner().clone();
    blocking(move || Ok(status(&state, &id, mode, lang))).await
}

/// All currently running translation jobs across all papers (pure in-memory lookup, no disk I/O).
#[tauri::command(async)]
pub fn translation_active(state: State<'_, Arc<AppState>>) -> Vec<ActiveJob> {
    let jobs = state.jobs();
    let mut out: Vec<ActiveJob> = jobs
        .iter()
        .filter(|(_, j)| j.running)
        .map(|((id, mode, lang), j)| {
            let (done, total) = if j.redo {
                (j.done, j.total)
            } else {
                ((j.base + j.done).min(j.paper_total), j.paper_total)
            };
            ActiveJob {
                id: id.clone(),
                title: j.title.clone(),
                mode: *mode,
                lang: *lang,
                done,
                total,
                redo: j.redo,
            }
        })
        .collect();
    out.sort_by(|a, b| a.title.cmp(&b.title));
    out
}

/// Only the Korean plain translation has older styles; everything else started at the current one.
fn has_styles(mode: Mode, lang: Lang) -> bool {
    mode == Mode::Plain && lang == Lang::Ko
}

pub fn status(state: &Arc<AppState>, id: &str, mode: Mode, lang: Lang) -> Status {
    let units = state.library.translations(id, mode, lang);
    let jobs = state.jobs();
    let job = jobs.get(&(id.to_string(), mode, lang));
    Status {
        total: job.map_or(0, |j| j.total),
        done: job.map_or(0, |j| j.done),
        running: job.is_some_and(|j| j.running),
        error: job.and_then(|j| j.error.clone()),
        redo: job.is_some_and(|j| j.running && j.redo),
        outdated: has_styles(mode, lang)
            && !units.is_empty()
            && state.library.style(id) < translate::STYLE,
        units,
    }
}

pub fn start_translation(
    state: &Arc<AppState>,
    id: String,
    mode: Mode,
    lang: Lang,
    redo: bool,
) -> Result<(), String> {
    let backend = state.backend("translate")?;
    let doc = state.library.doc(&id)?;
    let have = state.library.translations(&id, mode, lang);
    let all_units = doc.units();
    let paper_total = all_units.len();
    let order: Vec<u32> = all_units.iter().map(|u| u.id).collect();
    let base = if redo { 0 } else { have.len() };
    let pending: Vec<model::Unit> = all_units
        .into_iter()
        .filter(|u| redo || !have.contains_key(&u.id))
        .cloned()
        .collect();
    let batches = translate::batches(&pending);
    let headings = doc.heading_ids();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut jobs = state.jobs();
        let key = (id.clone(), mode, lang);
        if let Some(existing) = jobs.get(&key) {
            if existing.running {
                if !redo {
                    return Ok(());
                }
                // Cancel the old job so a manual retranslate with a newly chosen model starts immediately.
                existing.cancel.store(true, Ordering::Relaxed);
            }
        }
        jobs.insert(
            key,
            Job {
                title: doc.title.clone(),
                base,
                paper_total,
                total: pending.len(),
                done: 0,
                running: !batches.is_empty(),
                redo,
                error: None,
                cancel: cancel.clone(),
            },
        );
    }
    if batches.is_empty() {
        return Ok(());
    }
    // A paper translated from scratch is entirely in the current style. A redo only counts once
    // every unit has been replaced; until then the old style stays marked as outdated.
    if has_styles(mode, lang) && have.is_empty() {
        state.library.set_style(&id, translate::STYLE)?;
    }
    let glossary = state.library.glossary(&id, lang);
    let workers = backend.recommended_workers().min(batches.len().max(1));
    let state = state.clone();
    std::thread::spawn(move || {
        let queue = Mutex::new(batches.into_iter());
        let first_error: Mutex<Option<String>> = Mutex::new(None);
        // A worker panic would otherwise unwind out of this thread and leave the job marked as
        // running forever, so the paper could never be retranslated until the app restarted.
        let crashed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| {
                    let _usage = crate::usage::scope(Some(&id), "translate");
                    let mut session = llm::WorkerSession::new(&backend);
                    loop {
                        if cancel.load(Ordering::Relaxed) {
                            return;
                        }
                        let Some(batch) = queue.held().next() else {
                            return;
                        };
                        match translate::translate_batch_with_glossary(
                            &mut session,
                            &doc.title,
                            &batch,
                            &headings,
                            mode,
                            lang,
                            &glossary,
                            &cancel,
                        ) {
                            Ok(units) => {
                                let _ = state.library.add_translations(&id, mode, lang, &units);
                                // While redoing, what comes earlier may still be the old text.
                                if !redo {
                                    let _ = state.library.gloss_once(&id, mode, lang, &order);
                                }
                                if let Some(job) =
                                    state.jobs().get_mut(&(id.clone(), mode, lang))
                                {
                                    if Arc::ptr_eq(&job.cancel, &cancel) {
                                        job.done += batch.len();
                                    }
                                }
                            }
                            Err(e) => {
                                first_error.held().get_or_insert(e);
                                cancel.store(true, Ordering::Relaxed);
                                return;
                            }
                        }
                    }
                });
            }
        })));
        if redo {
            let _ = state.library.gloss_once(&id, mode, lang, &order);
        }
        let mut error = first_error.into_inner().unwrap_or_else(|e| e.into_inner());
        if crashed.is_err() {
            cancel.store(true, Ordering::Relaxed);
            error.get_or_insert_with(|| "Translation stopped unexpectedly. Try again".to_string());
        }
        if has_styles(mode, lang) && redo && error.is_none() && !cancel.load(Ordering::Relaxed) {
            let _ = state.library.set_style(&id, translate::STYLE);
        }
        if let Some(job) = state.jobs().get_mut(&(id.clone(), mode, lang)) {
            if Arc::ptr_eq(&job.cancel, &cancel) {
                job.running = false;
                job.error = error;
            }
        }
    });
    Ok(())
}

// ---- Zotero integration & annotations -------------------------------------------------------

#[tauri::command(async)]
pub fn zotero_config(state: State<'_, Arc<AppState>>) -> zotero::Config {
    state.zotero.config()
}

#[tauri::command]
pub fn zotero_set_settings(
    state: State<'_, Arc<AppState>>,
    settings: zotero::Settings,
) -> Result<zotero::Config, String> {
    state.zotero.save_settings(&settings)?;
    Ok(state.zotero.config())
}

/// Saves (or with an empty string, removes) the Zotero API key. When a new key is saved, queries
/// `/keys/{key}` to auto-populate the user ID and username when possible.
#[tauri::command]
pub async fn zotero_set_key(
    state: State<'_, Arc<AppState>>,
    key: String,
) -> Result<zotero::Config, String> {
    let state = state.inner().clone();
    blocking(move || {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            state.zotero.set_key(None)?;
            return Ok(state.zotero.config());
        }
        state.zotero.set_key(Some(trimmed))?;
        if let Ok(info) = zotero::verify_key(trimmed) {
            let mut s = state.zotero.settings();
            s.user_id = info.user_id;
            s.username = info.username;
            let _ = state.zotero.save_settings(&s);
        }
        Ok(state.zotero.config())
    })
    .await
}

#[tauri::command]
pub async fn zotero_pick_local_dir(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<Option<zotero::Config>, String> {
    use tauri_plugin_dialog::DialogExt;
    let state = state.inner().clone();
    blocking(move || {
        let Some(picked) = app.dialog().file().blocking_pick_folder() else {
            return Ok(None);
        };
        let path = picked
            .into_path()
            .map_err(|_| "Couldn't read the folder path".to_string())?;
        let mut s = state.zotero.settings();
        s.local_dir = path.display().to_string();
        state.zotero.save_settings(&s)?;
        Ok(Some(state.zotero.config()))
    })
    .await
}

#[tauri::command]
pub fn zotero_open_key_page(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(zotero::ZOTERO_KEY_PAGE, None::<&str>)
        .map_err(|_| "Couldn't open the browser".to_string())
}

#[tauri::command]
pub fn zotero_set_webdav_password(
    state: State<'_, Arc<AppState>>,
    password: String,
) -> Result<zotero::Config, String> {
    state
        .zotero
        .set_webdav_password((!password.is_empty()).then_some(password.as_str()))?;
    Ok(state.zotero.config())
}

#[tauri::command]
pub async fn zotero_test_webdav(state: State<'_, Arc<AppState>>) -> Result<String, String> {
    let state = state.inner().clone();
    blocking(move || zotero::test_webdav(&state.zotero)).await
}

#[tauri::command]
pub async fn zotero_test(state: State<'_, Arc<AppState>>) -> Result<zotero::KeyInfo, String> {
    let state = state.inner().clone();
    blocking(move || {
        let key = state
            .zotero
            .key()
            .ok_or_else(|| "Add a Zotero API key in Zotero settings".to_string())?;
        let info = zotero::verify_key(&key)?;
        let mut s = state.zotero.settings();
        if s.user_id.trim().is_empty() || s.user_id != info.user_id {
            s.user_id = info.user_id.clone();
            s.username = info.username.clone();
            let _ = state.zotero.save_settings(&s);
        }
        Ok(info)
    })
    .await
}

#[tauri::command]
pub async fn zotero_collections(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<zotero::Collection>, String> {
    let state = state.inner().clone();
    blocking(move || zotero::list_collections(&state.zotero)).await
}

#[tauri::command]
pub async fn zotero_items(
    state: State<'_, Arc<AppState>>,
    collection: Option<String>,
    query: Option<String>,
    start: usize,
    limit: Option<usize>,
) -> Result<zotero::ItemsPage, String> {
    let state = state.inner().clone();
    blocking(move || {
        zotero::list_items(
            &state.zotero,
            collection.as_deref(),
            query.as_deref(),
            start,
            limit.unwrap_or(40),
        )
    })
    .await
}

#[tauri::command]
pub async fn zotero_update_item(
    state: State<'_, Arc<AppState>>,
    item_key: String,
    patch: zotero::UpdateItemInput,
) -> Result<zotero::ZoteroItem, String> {
    let state = state.inner().clone();
    blocking(move || zotero::update_item(&state.library, &state.zotero, &item_key, patch)).await
}

#[tauri::command]
pub async fn zotero_delete_item(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    item_key: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || {
        let doc_id = format!("zotero-{}", item_key.to_ascii_lowercase());
        {
            let jobs = state.jobs();
            for ((id, _, _), job) in jobs.iter() {
                if id == &doc_id {
                    job.cancel.store(true, Ordering::Relaxed);
                }
            }
        }
        removing(&app, &state, || zotero::delete_item(&state.library, &state.zotero, &item_key))
    })
    .await
}

#[tauri::command]
pub async fn zotero_restore_item(
    state: State<'_, Arc<AppState>>,
    item_key: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || zotero::restore_item(&state.zotero, &item_key)).await
}

#[tauri::command]
pub async fn zotero_delete_item_permanently(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    item_key: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || removing(&app, &state, || zotero::delete_item_permanently(&state.library, &state.zotero, &item_key)))
        .await
}

#[tauri::command]
pub async fn zotero_empty_trash(app: tauri::AppHandle, state: State<'_, Arc<AppState>>) -> Result<usize, String> {
    let state = state.inner().clone();
    blocking(move || removing(&app, &state, || zotero::empty_trash(&state.library, &state.zotero))).await
}

#[tauri::command]
pub async fn zotero_all_items(
    state: State<'_, Arc<AppState>>,
    force: Option<bool>,
) -> Result<Vec<zotero::ZoteroItem>, String> {
    let state = state.inner().clone();
    blocking(move || zotero::list_all_items(&state.zotero, force.unwrap_or(false))).await
}

#[tauri::command]
pub async fn zotero_merge_duplicates(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    primary_key: String,
    trash_keys: Vec<String>,
    patch: zotero::UpdateItemInput,
) -> Result<zotero::ZoteroItem, String> {
    let state = state.inner().clone();
    blocking(move || {
        let (item, moved) = zotero::merge_duplicates(&state.library, &state.zotero, &primary_key, trash_keys, patch)?;
        if let Some(meta) = state.library.meta(&format!("zotero-{}", primary_key.to_ascii_lowercase())) {
            paper_moved(&app, &state, &zotero::Added { meta, moved });
        }
        Ok(item)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroSavedDoc {
    pub meta: Meta,
    pub item: Option<zotero::ZoteroItem>,
}

#[tauri::command]
pub async fn zotero_add_existing_doc(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    collections: Vec<String>,
) -> Result<ZoteroSavedDoc, String> {
    let state = state.inner().clone();
    blocking(move || {
        let added = zotero::add_existing_doc_to_zotero(&state.library, &state.zotero, &doc_id, &collections)?;
        // At once: the opened copy is gone, and asking Zotero for its items can take long or fail.
        paper_moved(&app, &state, &added);
        let item = zotero::item_of(&state.zotero, &added.meta.id);
        Ok(ZoteroSavedDoc { meta: added.meta, item })
    })
    .await
}

#[tauri::command]
pub async fn zotero_batch_modify(
    state: State<'_, Arc<AppState>>,
    input: zotero::BatchModifyInput,
) -> Result<Vec<zotero::ZoteroItem>, String> {
    let state = state.inner().clone();
    blocking(move || zotero::batch_modify_items(&state.zotero, input)).await
}

#[tauri::command]
pub async fn zotero_batch_delete(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    item_keys: Vec<String>,
) -> Result<usize, String> {
    let state = state.inner().clone();
    blocking(move || {
        {
            let jobs = state.jobs();
            for k in &item_keys {
                let doc_id = format!("zotero-{}", k.to_ascii_lowercase());
                for ((id, _, _), job) in jobs.iter() {
                    if id == &doc_id {
                        job.cancel.store(true, Ordering::Relaxed);
                    }
                }
            }
        }
        removing(&app, &state, || zotero::batch_delete_items(&state.library, &state.zotero, item_keys))
    })
    .await
}

#[tauri::command]
pub async fn save_text_file(
    app: tauri::AppHandle,
    default_name: String,
    content: String,
    ext: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    blocking(move || {
        let mut builder = app.dialog().file().set_file_name(&default_name);
        if let Some(ref e) = ext {
            let clean = e.trim().trim_start_matches('.');
            if !clean.is_empty() {
                builder = builder.add_filter(clean.to_uppercase(), &[clean]);
            }
        }
        let Some(picked) = builder.blocking_save_file() else {
            return Ok(None);
        };
        let path = picked
            .into_path()
            .map_err(|_| "Couldn't read the chosen file path".to_string())?;
        std::fs::write(&path, content.as_bytes())
            .map_err(|_| "Couldn't save the file".to_string())?;
        Ok(Some(path.display().to_string()))
    })
    .await
}

#[tauri::command]
pub async fn zotero_create_collection(
    state: State<'_, Arc<AppState>>,
    name: String,
    parent_key: Option<String>,
    own_key: Option<String>,
) -> Result<zotero::Collection, String> {
    let state = state.inner().clone();
    blocking(move || zotero::create_collection(&state.zotero, &name, parent_key.as_deref(), own_key.as_deref())).await
}

#[tauri::command]
pub async fn zotero_rename_collection(
    state: State<'_, Arc<AppState>>,
    col_key: String,
    name: String,
) -> Result<zotero::Collection, String> {
    let state = state.inner().clone();
    blocking(move || zotero::rename_collection(&state.zotero, &col_key, &name)).await
}

#[tauri::command]
pub async fn zotero_delete_collection(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    col_key: String,
    delete_items: Option<bool>,
) -> Result<zotero::DeleteCollectionResult, String> {
    let state = state.inner().clone();
    blocking(move || {
        let res = removing(&app, &state, || {
            zotero::delete_collection(&state.library, &state.zotero, &col_key, delete_items.unwrap_or(false))
        })?;
        if !res.deleted_items.is_empty() {
            let deleted: std::collections::HashSet<&str> =
                res.deleted_items.iter().map(String::as_str).collect();
            let jobs = state.jobs();
            for ((id, _, _), job) in jobs.iter() {
                if deleted.contains(id.as_str()) {
                    job.cancel.store(true, Ordering::Relaxed);
                }
            }
        }
        Ok(res)
    })
    .await
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "event", content = "data")]
pub enum ZoteroImportEvent {
    Stage { stage: String },
}

#[tauri::command]
pub async fn zotero_import(
    state: State<'_, Arc<AppState>>,
    item_key: String,
    attachment_key: Option<String>,
    title: Option<String>,
    arxiv_id: Option<String>,
    doi: Option<String>,
    url: Option<String>,
    pdf_first: bool,
    on_event: tauri::ipc::Channel<ZoteroImportEvent>,
) -> Result<zotero::ImportResult, String> {
    let state = state.inner().clone();
    blocking(move || {
        if pdf_first {
            let opened = zotero::open_pdf_first(&state.library, &state.zotero, &item_key, attachment_key.as_deref(), title.as_deref());
            if let Some(opened) = opened {
                return Ok(opened);
            }
        }
        zotero::import_item_with_progress(
            &state.library,
            &state.zotero,
            &item_key,
            attachment_key.as_deref(),
            title.as_deref(),
            arxiv_id.as_deref(),
            doi.as_deref(),
            url.as_deref(),
            |stage| {
                let _ = on_event.send(ZoteroImportEvent::Stage {
                    stage: stage.to_string(),
                });
            },
        )
    })
    .await
}

/// Reads the text of a paper that was opened with its PDF alone.
#[tauri::command]
pub async fn zotero_read_text(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    arxiv_id: Option<String>,
    doi: Option<String>,
    url: Option<String>,
) -> Result<Doc, String> {
    let state = state.inner().clone();
    blocking(move || {
        zotero::read_text(&state.library, &state.zotero, &doc_id, arxiv_id.as_deref(), doi.as_deref(), url.as_deref())
    })
    .await
}

#[tauri::command(async)]
pub fn paper_zotero_link(state: State<'_, Arc<AppState>>, doc_id: String) -> Option<ZoteroLink> {
    state.library.zotero_link(&doc_id)
}

/// The tags on every paper's annotations, for suggesting them again: one list per annotation.
#[tauri::command(async)]
pub fn annotation_tags(state: State<'_, Arc<AppState>>) -> Vec<Vec<String>> {
    let library = &state.library;
    library
        .annotated_ids()
        .iter()
        .flat_map(|id| library.annotations(id))
        .filter(|a| a.sync_state != SyncState::PendingDelete && !a.tags.is_empty())
        .map(|a| a.tags)
        .collect()
}

// These read and write files, so they run off the window's thread (`async`): there they would hold
// up typing and scrolling.
#[tauri::command(async)]
pub fn annotations_list(state: State<'_, Arc<AppState>>, doc_id: String) -> Vec<Annotation> {
    state
        .library
        .annotations(&doc_id)
        .into_iter()
        .filter(|a| a.sync_state != SyncState::PendingDelete)
        .collect()
}

#[tauri::command(async)]
pub fn annotation_create(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    input: CreateAnnotationInput,
) -> Result<Annotation, String> {
    // The window may not have heard yet that the paper was added to Zotero.
    let doc_id = state.library.current_id(&doc_id);
    state.library.doc_stamp(&doc_id)?;
    let link = state.library.zotero_link(&doc_id);
    let pdf_map = state.library.pdf_map(&doc_id);
    let created = annotations::create_local(input, link.as_ref(), pdf_map.as_deref());
    state.library.update_annotations(&doc_id, |all| all.push(created.clone()))?;
    Ok(created)
}

#[tauri::command(async)]
pub fn annotation_update(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    id: String,
    patch: UpdateAnnotationInput,
) -> Result<Annotation, String> {
    let doc_id = state.library.current_id(&doc_id);
    // Only a move needs to know the words on the page.
    let pdf_map = patch.position.as_ref().and_then(|_| state.library.pdf_map(&doc_id));
    state
        .library
        .update_annotations(&doc_id, |all| {
            let ann = all.iter_mut().find(|a| a.is(&id) && a.sync_state != SyncState::PendingDelete)?;
            annotations::apply_update(ann, patch, pdf_map.as_deref());
            Some(ann.clone())
        })?
        .ok_or_else(|| "Couldn't find the annotation".to_string())
}

#[tauri::command(async)]
pub fn annotation_delete(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    id: String,
) -> Result<(), String> {
    let doc_id = state.library.current_id(&doc_id);
    let linked = state.library.zotero_link(&doc_id).is_some();
    let found = state.library.update_annotations(&doc_id, |all| {
        let mut found = false;
        all.retain_mut(|ann| {
            if !ann.is(&id) {
                return true;
            }
            found = true;
            // In a linked paper it may be in Zotero without this side knowing yet.
            if ann.zotero_key.is_some() || linked {
                ann.delete();
                true
            } else {
                false
            }
        });
        found
    })?;
    found.then_some(()).ok_or_else(|| "Couldn't find the annotation".to_string())
}

/// What was made here and can't go to Zotero as it is, and why.
#[tauri::command]
pub async fn zotero_sync_problems(state: State<'_, Arc<AppState>>) -> Result<Vec<zotero::SyncProblem>, String> {
    let state = state.inner().clone();
    blocking(move || Ok(zotero::sync_problems(&state.library, &state.zotero))).await
}

/// How many changes to papers wait for another Zotero account than the one connected now.
#[tauri::command]
pub async fn zotero_waiting_elsewhere(state: State<'_, Arc<AppState>>) -> Result<usize, String> {
    let state = state.inner().clone();
    blocking(move || Ok(zotero::waiting_elsewhere(&state.library, &state.zotero))).await
}

/// Sends what is left over in any paper: made offline, or just before the app or the paper was closed.
#[tauri::command]
pub async fn zotero_sync_pending(state: State<'_, Arc<AppState>>, marks: bool) -> Result<zotero::PendingSync, String> {
    let state = state.inner().clone();
    blocking(move || zotero::sync_pending(&state.library, &state.zotero, marks)).await
}

#[tauri::command]
pub async fn annotations_sync(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
) -> Result<SyncSummary, String> {
    let state = state.inner().clone();
    blocking(move || zotero::sync_paper_annotations(&state.library, &state.zotero, &doc_id)).await
}

// ---- Storage & cache management -------------------------------------------------------------

#[tauri::command]
pub async fn storage_summary(
    state: State<'_, Arc<AppState>>,
) -> Result<storage::StorageSummary, String> {
    let state = state.inner().clone();
    blocking(move || Ok(storage::inspect(&state.library))).await
}

#[tauri::command]
pub async fn storage_clear_cache(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    target: String,
    paper_id: Option<String>,
    keep_unsynced_notes: Option<bool>,
) -> Result<storage::ClearResult, String> {
    let state = state.inner().clone();
    blocking(move || match target.as_str() {
        "images" => Ok(storage::clear_images(&state.library, paper_id.as_deref())),
        "ai" => Ok(storage::clear_ai_cache(&state.library, paper_id.as_deref())),
        "translations" => {
            if let Some(ref pid) = paper_id {
                let jobs = state.jobs();
                for ((id, _, _), job) in jobs.iter() {
                    if id == pid {
                        job.cancel.store(true, Ordering::Relaxed);
                    }
                }
            } else {
                state.cancel_all();
            }
            Ok(storage::clear_translations(
                &state.library,
                paper_id.as_deref(),
            ))
        }
        "memory" => {
            zotero::clear_caches();
            llm::clear_caches();
            Ok(storage::ClearResult {
                removed_files: 0,
                freed_bytes: 0,
                summary: storage::inspect(&state.library),
            })
        }
        "all-papers" => {
            state.cancel_all();
            removing(&app, &state, || Ok(storage::clear_all_papers(&state.library, keep_unsynced_notes.unwrap_or(true))))
        }
        _ => Err("Unknown cache target".into()),
    })
    .await
}

#[tauri::command]
pub async fn storage_restore_images(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<Option<Doc>, String> {
    let state = state.inner().clone();
    blocking(move || storage::restore_images(&state.library, &state.zotero, &id)).await
}

#[tauri::command]
pub async fn paper_reload_components(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<Doc, String> {
    let state = state.inner().clone();
    blocking(move || {
        // Sync annotations with Zotero first so no local highlights/notes are lost during reload.
        if state.library.zotero_link(&id).is_some() {
            let _ = zotero::sync_paper_annotations(&state.library, &state.zotero, &id);
        }
        storage::reload_components(&state.library, &state.zotero, &id)
    })
    .await
}

/// Makes a paper again that an older version of the app read from its PDF. Nothing happens (and
/// nothing is returned) when it is translated already: that is left to the reader to decide.
#[tauri::command]
pub async fn paper_renew_text(state: State<'_, Arc<AppState>>, id: String) -> Result<Option<Doc>, String> {
    let state = state.inner().clone();
    blocking(move || {
        let idle = || !state.jobs().iter().any(|((doc, _, _), job)| doc == &id && job.running);
        storage::renew_pdf_text(&state.library, &state.zotero, &id, idle)
    })
    .await
}

#[tauri::command]
pub async fn paper_refetch_source(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<Doc, String> {
    // Cancel any active translation jobs for this paper before replacing its cached document.
    {
        let jobs = state.jobs();
        for ((doc_id, _, _), job) in jobs.iter() {
            if doc_id == &id {
                job.cancel.store(true, Ordering::Relaxed);
            }
        }
    }
    let state = state.inner().clone();
    blocking(move || {
        // Always sync annotations with Zotero first before re-fetching the original source.
        if state.library.zotero_link(&id).is_some() {
            let _ = zotero::sync_paper_annotations(&state.library, &state.zotero, &id);
        }
        storage::refetch_source(&state.library, &state.zotero, &id)
    })
    .await
}

/// Returns a formatted BibTeX citation for a library paper: prefers Zotero's official BibTeX
/// export (when linked), then arXiv's official `/bibtex/<id>`, with an offline synthesized fallback.
#[tauri::command]
pub async fn paper_bibtex(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
) -> Result<String, String> {
    let state = state.inner().clone();
    blocking(move || {
        let doc = state.library.doc(&doc_id)?;
        if let Some(link) = state.library.zotero_link(&doc_id) {
            if let Some(bib) = zotero::fetch_item_bibtex(&state.zotero, &link.item_key) {
                return Ok(bib);
            }
        }
        let arxiv_id = doc_id
            .strip_prefix("arxiv-")
            .map(|s| s.replace('_', "/"))
            .or_else(|| arxiv::parse_id(&doc.source))
            .or_else(|| arxiv::find_id_in_text(&doc.source));
        if let Some(ref aid) = arxiv_id {
            if let Some(bib) = arxiv::fetch_bibtex(aid) {
                return Ok(bib);
            }
        }
        // Offline / local PDF fallback: synthesize a clean, valid BibTeX entry.
        let key_base: String = doc
            .title
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(24)
            .collect::<String>()
            .to_lowercase();
        let cite_key = if key_base.is_empty() {
            "paper".to_string()
        } else {
            key_base
        };
        let clean_title = doc.title.replace(['{', '}'], "");
        if let Some(aid) = arxiv_id {
            Ok(format!(
                "@misc{{{cite_key},\n  title={{{{{clean_title}}}}},\n  eprint={{{aid}}},\n  archivePrefix={{arXiv}},\n  url={{https://arxiv.org/abs/{aid}}}\n}}"
            ))
        } else {
            Ok(format!(
                "@misc{{{cite_key},\n  title={{{{{clean_title}}}}}\n}}"
            ))
        }
    })
    .await
}

#[tauri::command]
pub fn storage_open_folder(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = state
        .library
        .root()
        .parent()
        .unwrap_or_else(|| state.library.root());
    app.opener()
        .open_path(dir.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|_| "Couldn't open the data folder".to_string())
}

// ---- PDF view -------------------------------------------------------------------------------

/// The paper's original PDF, as raw bytes for the PDF view.
#[tauri::command]
pub async fn paper_pdf_bytes(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
) -> Result<tauri::ipc::Response, String> {
    let state = state.inner().clone();
    let bytes = blocking(move || {
        crate::pictures::close_pages(&doc_id);
        zotero::resolve_pdf_bytes_for_doc(&state.library, &state.zotero, &doc_id)
    })
    .await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Finds passages of the paper in its PDF, so the text and the pages can point at each other.
/// `items` go in reading order; those that aren't in the PDF are left out of the answer.
#[tauri::command]
pub async fn paper_pdf_align(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    items: Vec<crate::pdfalign::AlignItem>,
) -> Result<tauri::ipc::Response, String> {
    let state = state.inner().clone();
    blocking(move || {
        let library = &state.library;
        // The whole paper is looked up each time it is opened; a few passages are not worth a file.
        let whole = items.len() >= 40;
        let stamp = || Some(crate::pdfalign::stamp(&items, &library.pdf_map_stamp(&doc_id)?));
        if let Some(saved) = whole.then(stamp).flatten().and_then(|of| library.alignment(&doc_id, &of)) {
            return Ok(tauri::ipc::Response::new(saved));
        }
        let map = zotero::pdf_map_for_doc(library, &state.zotero, &doc_id)
            .ok_or_else(|| "Couldn't read the text of this PDF".to_string())?;
        let json = serde_json::to_string(&crate::pdfalign::align(&map, &items)).map_err(|e| e.to_string())?;
        if let Some(of) = whole.then(stamp).flatten() {
            library.set_alignment(&doc_id, &of, &json);
        }
        Ok(tauri::ipc::Response::new(json))
    })
    .await
}

/// Where the figures and tables are on the PDF's pages.
#[tauri::command]
pub async fn paper_pdf_areas(state: State<'_, Arc<AppState>>, doc_id: String) -> Result<tauri::ipc::Response, String> {
    let state = state.inner().clone();
    blocking(move || {
        let (library, store) = (&state.library, &state.zotero);
        pdf_areas(library, &doc_id, || zotero::resolve_pdf_bytes_for_doc(library, store, &doc_id)).map(tauri::ipc::Response::new)
    })
    .await
}

/// What `paper_pdf_areas` answers: as it was kept, or found in the PDF and then kept.
fn pdf_areas(library: &crate::library::Library, doc_id: &str, pdf: impl FnOnce() -> Result<Vec<u8>, String>) -> Result<String, String> {
    let stamp = library.pdf_map_stamp(doc_id).map(|s| format!("{}-{s}", crate::pdflow::AREAS));
    if let Some(saved) = stamp.as_ref().and_then(|of| library.pdf_areas(doc_id, of)) {
        return Ok(saved);
    }
    let bytes = pdf()?;
    let found = std::panic::catch_unwind(move || {
        let text = crate::pdfread::read(&bytes).ok()?;
        Some(crate::pdflow::areas(text.pages, &text.outline))
    });
    let found = found.ok().flatten().ok_or("Couldn't read the text of this PDF")?;
    let json = serde_json::to_string(&found).map_err(|e| e.to_string())?;
    if let Some(of) = stamp {
        library.set_pdf_areas(doc_id, &of, &json);
    }
    Ok(json)
}

/// Where "Figure 3" or "Table 4" is: the page, and the part of it whose caption begins so.
fn float_named(areas: &serde_json::Value, label: &str) -> Option<(usize, [f64; 4])> {
    let (kind, number) = label.split_once(' ')?;
    let is = |caption: &str| {
        let caption = caption.trim_start();
        let Some(head) = caption.get(..3).filter(|h| h.eq_ignore_ascii_case(&kind[..3.min(kind.len())])) else { return false };
        let rest = caption[head.len()..].trim_start_matches(|c: char| c.is_alphabetic() || c == '.').trim_start();
        rest.strip_prefix(number).is_some_and(|r| !r.starts_with(|c: char| c.is_ascii_digit()))
    };
    areas.as_array()?.iter().find_map(|page| {
        let float = page["floats"].as_array()?.iter().find(|f| f["caption"].as_str().is_some_and(is))?;
        Some((page["pageIndex"].as_u64()? as usize, serde_json::from_value(float["rect"].clone()).ok()?))
    })
}

/// A figure or table of a paper by its name, as its PDF prints it. Only from a PDF that is on this Mac: nothing is fetched to
/// illustrate an answer.
#[tauri::command]
pub async fn paper_float(state: State<'_, Arc<AppState>>, doc_id: String, label: String, width: f64) -> Result<Option<String>, String> {
    use base64::Engine;
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let state = state.inner().clone();
    blocking(move || {
        let _one = ONE.held();
        let Some(bytes) = zotero::pdf_here(&state.library, &state.zotero, &doc_id).and_then(|p| std::fs::read(p).ok()) else { return Ok(None) };
        let areas = pdf_areas(&state.library, &doc_id, || Ok(bytes.clone()))?;
        let Some((page, rect)) = serde_json::from_str(&areas).ok().and_then(|a| float_named(&a, &label)) else { return Ok(None) };
        let scale = (width / (rect[2] - rect[0]).max(1.)).clamp(0.4, 3.);
        let jpeg = crate::pdfkit::Renderer::new(&bytes).and_then(|r| r.crop_at(page, rect, scale, false));
        Ok(jpeg.map(|j| format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(j))))
    })
    .await
}

#[cfg(test)]
mod float_tests {
    #[test]
    #[ignore = "times a PDF given as PDF_FILE"]
    fn time_of_a_picture() {
        let path = std::env::var("PDF_FILE").unwrap();
        for _ in 0..4 {
            let start = std::time::Instant::now();
            let bytes = std::fs::read(&path).unwrap();
            let jpeg = crate::pdfkit::Renderer::new(&bytes).and_then(|r| r.crop_at(1, [60., 400., 550., 700.], 1.55, false));
            println!("{} ms, {} bytes", start.elapsed().as_millis(), jpeg.map_or(0, |j| j.len()));
        }
    }

    #[test]
    fn a_figure_is_found_by_its_name() {
        let areas = serde_json::json!([
            { "pageIndex": 0, "floats": [{ "caption": "Fig. 12: Later", "rect": [1., 2., 3., 4.] }] },
            { "pageIndex": 4, "floats": [{ "caption": "TABLE 1 Results", "rect": [5., 6., 7., 8.] }, { "caption": "Figure 1. Overview", "rect": [9., 9., 10., 10.] }] },
        ]);
        let find = |l: &str| super::float_named(&areas, l).map(|(p, r)| (p, r[0]));
        assert_eq!(find("Figure 1"), Some((4, 9.)));
        assert_eq!(find("Figure 12"), Some((0, 1.)));
        assert_eq!(find("Table 1"), Some((4, 5.)));
        for none in ["Table 2", "Figure", "", "그림 1"] {
            assert_eq!(find(none), None, "{none}");
        }
    }
}

#[tauri::command]
pub async fn paper_pdf_open_external(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    doc_id: String,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let state = state.inner().clone();
    let path = blocking(move || {
        zotero::resolve_pdf_file_for_doc(&state.library, &state.zotero, &doc_id)
    })
    .await?;
    app.opener()
        .open_path(path.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|_| "Couldn't open the PDF in Preview".to_string())
}

// ---- Zotero Rich Child Notes (HTML <-> Markdown) -------------------------------------------

#[tauri::command]
pub async fn paper_notes_list(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
) -> Result<Vec<zotero::PaperNote>, String> {
    let state = state.inner().clone();
    blocking(move || {
        let id = state.library.current_id(&doc_id);
        // What was distilled is one of them.
        let _ = distill_note::together(&state.library, &id);
        Ok(zotero::load_local_notes(&state.library, &id))
    })
    .await
}

/// Brings the paper's notes and Zotero's together.
#[tauri::command]
pub async fn paper_notes_sync(state: State<'_, Arc<AppState>>, doc_id: String) -> Result<zotero::NotesSync, String> {
    let state = state.inner().clone();
    blocking(move || zotero::sync_paper_notes(&state.library, &state.zotero, &state.library.current_id(&doc_id))).await
}

#[tauri::command]
pub async fn paper_note_save(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    note_id: Option<String>,
    markdown: String,
    was: Option<String>,
) -> Result<zotero::PaperNote, String> {
    let state = state.inner().clone();
    blocking(move || {
        zotero::save_paper_note(&state.library, &state.library.current_id(&doc_id), note_id.as_deref(), &markdown, was.as_deref())
    })
    .await
}

/// Keeps a picture (a data URL) for a note; returns the name to put in the note.
#[tauri::command]
pub async fn note_picture_add(state: State<'_, Arc<AppState>>, data: String) -> Result<String, String> {
    let state = state.inner().clone();
    blocking(move || zotero::add_note_picture(&state.library, &data)).await
}

#[tauri::command]
pub async fn note_picture(state: State<'_, Arc<AppState>>, id: String) -> Result<String, String> {
    let state = state.inner().clone();
    blocking(move || zotero::note_picture(&state.library, &state.zotero, &id)).await
}

#[tauri::command]
pub async fn paper_note_delete(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    note_id: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || zotero::delete_paper_note(&state.library, &state.library.current_id(&doc_id), &note_id)).await
}

// ---- Browser Connector Export (Chrome/Arc/Brave Manifest V3) -------------------------------

#[tauri::command]
pub fn install_browser_connector(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<String, String> {
    use tauri_plugin_opener::OpenerExt;
    let base = state
        .library
        .root()
        .parent()
        .unwrap_or_else(|| state.library.root());
    let dir = base.join("browser-connector");
    std::fs::create_dir_all(&dir)
        .map_err(|_| "Couldn't create browser connector folder".to_string())?;
    let manifest = r#"{
  "manifest_version": 3,
  "name": "Save to Readdikulus",
  "version": "1.0.0",
  "description": "One-click save the current arXiv / DOI / PDF paper into Readdikulus & Zotero.",
  "permissions": ["activeTab"],
  "action": {
    "default_title": "Save to Readdikulus"
  },
  "background": {
    "service_worker": "background.js"
  }
}
"#;
    let bg = r#"chrome.action.onClicked.addListener((tab) => {
  if (!tab || !tab.url) return;
  const target = "readdikulus://add?url=" + encodeURIComponent(tab.url);
  chrome.tabs.update(tab.id, { url: target });
});
"#;
    std::fs::write(dir.join("manifest.json"), manifest)
        .and_then(|_| std::fs::write(dir.join("background.js"), bg))
        .map_err(|_| "Couldn't write browser connector files".to_string())?;
    let path_str = dir.to_string_lossy().into_owned();
    let _ = app.opener().open_path(path_str.clone(), None::<&str>);
    Ok(path_str)
}

// ---- Global Full-Text Search ---------------------------------------------------------------

#[tauri::command]
pub async fn library_search_fulltext(
    state: State<'_, Arc<AppState>>,
    query: String,
    lang: String,
    limit: Option<usize>,
) -> Result<Vec<storage::FullTextHit>, String> {
    let lang = Lang::from_code(&lang).ok_or_else(|| format!("Unsupported language: {lang}"))?;
    let state = state.inner().clone();
    blocking(move || Ok(storage::search_fulltext(&state.library, &query, lang, limit.unwrap_or(30))))
        .await
}

// ---- Multi-Paper Comparison AI Survey ------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareRequestPaper {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub year: String,
    #[serde(default)]
    pub authors: Vec<String>,
    #[serde(default)]
    pub venue: String,
    #[serde(default)]
    pub doi: String,
    #[serde(default)]
    pub url: String,
}

#[tauri::command]
pub async fn ai_compare_papers(
    state: State<'_, Arc<AppState>>,
    papers: Vec<CompareRequestPaper>,
    question: String,
    history: Vec<recommend::Turn>,
    lang: String,
    request: Option<String>,
    on_event: tauri::ipc::Channel<AskEvent>,
) -> Result<AskReply, String> {
    let lang = Lang::from_code(&lang).ok_or_else(|| format!("Unsupported language: {lang}"))?;
    let state = state.inner().clone();
    let running = ask::Running::start(request);
    blocking(move || {
        let _usage = crate::usage::scope(None, "compare");
        let backend = state.backend("research")?;
        let mut inputs: Vec<ask::ComparePaperInput> = Vec::with_capacity(papers.len());
        for p in papers.into_iter().take(6) {
            let text = match state.library.doc(&p.id) {
                Ok(doc) => ask::doc_digest(&doc),
                Err(_) => format!(
                    "Title: {}\nAuthors: {}\nYear: {}\nVenue: {}\nDOI: {}\nURL: {}\n(Full text not downloaded locally yet; compare based on bibliographic info and note what is missing.)",
                    p.title,
                    p.authors.join(", "),
                    p.year,
                    p.venue,
                    p.doi,
                    p.url
                ),
            };
            let mut highlights: Vec<String> = state
                .library
                .annotations(&p.id)
                .into_iter()
                .filter_map(|a| {
                    let s = if a.comment.is_empty() {
                        a.text
                    } else if a.text.is_empty() {
                        a.comment
                    } else {
                        format!("{} (Note: {})", a.text, a.comment)
                    };
                    (!s.trim().is_empty()).then_some(s)
                })
                .collect();
            for n in zotero::load_local_notes(&state.library, &p.id) {
                if !n.markdown.trim().is_empty() {
                    highlights.push(zotero::without_pictures(&n.markdown));
                }
            }
            inputs.push(ask::ComparePaperInput {
                id: p.id,
                title: p.title,
                year: p.year,
                authors: p.authors,
                venue: p.venue,
                text,
                highlights,
            });
        }
        let reply = ask::compare_papers_stream(&backend, &inputs, &question, &history, lang, running.cancel(), |chunk| {
            let _ = on_event.send(AskEvent::Delta {
                text: chunk.to_string(),
            });
        })?;
        Ok(AskReply { reply })
    })
    .await
}

// ---- Per-Paper Translation Glossary & Single-Unit Retry ------------------------------------

#[tauri::command(async)]
pub fn glossary_get(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    lang: String,
) -> Result<Vec<translate::GlossaryEntry>, String> {
    let lang = Lang::from_code(&lang).ok_or_else(|| format!("Unsupported language: {lang}"))?;
    Ok(state.library.glossary(&doc_id, lang))
}

#[tauri::command]
pub fn glossary_set(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    lang: String,
    entries: Vec<translate::GlossaryEntry>,
) -> Result<Vec<translate::GlossaryEntry>, String> {
    let lang = Lang::from_code(&lang).ok_or_else(|| format!("Unsupported language: {lang}"))?;
    let clean: Vec<translate::GlossaryEntry> = entries
        .into_iter()
        .filter(|e| !e.term.trim().is_empty() && !e.translation.trim().is_empty())
        .map(|e| translate::GlossaryEntry {
            term: e.term.trim().to_string(),
            translation: e.translation.trim().to_string(),
        })
        .collect();
    state.library.set_glossary(&doc_id, lang, &clean)?;
    Ok(clean)
}

#[tauri::command]
pub async fn glossary_extract(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    lang: String,
) -> Result<Vec<translate::GlossaryEntry>, String> {
    let lang = Lang::from_code(&lang).ok_or_else(|| format!("Unsupported language: {lang}"))?;
    let state = state.inner().clone();
    blocking(move || {
        let _usage = crate::usage::scope(Some(&doc_id), "glossary");
        let doc = state.library.doc(&doc_id)?;
        let backend = state.backend("translate")?;
        let sample = ask::doc_digest(&doc);
        let extracted = translate::extract_glossary(&backend, &doc.title, &sample, lang)?;
        state.library.set_glossary(&doc_id, lang, &extracted)?;
        Ok(extracted)
    })
    .await
}

#[tauri::command]
pub async fn translation_retry_unit(
    state: State<'_, Arc<AppState>>,
    id: String,
    unit_id: u32,
    mode: Mode,
    lang: String,
) -> Result<Vec<String>, String> {
    let lang = Lang::from_code(&lang).ok_or_else(|| format!("Unsupported language: {lang}"))?;
    let state = state.inner().clone();
    blocking(move || {
        let _usage = crate::usage::scope(Some(&id), "translate");
        let doc = state.library.doc(&id)?;
        let unit = doc
            .units()
            .into_iter()
            .find(|u| u.id == unit_id)
            .cloned()
            .ok_or_else(|| "Paragraph not found".to_string())?;
        let headings = doc.heading_ids();
        let glossary = state.library.glossary(&id, lang);
        let backend = state.backend("translate")?;
        let mut session = llm::WorkerSession::new(&backend);
        let cancel = AtomicBool::new(false);
        let out = translate::translate_batch_with_glossary(
            &mut session,
            &doc.title,
            std::slice::from_ref(&unit),
            &headings,
            mode,
            lang,
            &glossary,
            &cancel,
        )?;
        let translated = out
            .into_iter()
            .next()
            .ok_or_else(|| "Translation returned empty".to_string())?;
        state
            .library
            .add_translations(&id, mode, lang, std::slice::from_ref(&translated))?;
        let order: Vec<u32> = doc.units().iter().map(|u| u.id).collect();
        state.library.gloss_once(&id, mode, lang, &order)?;
        Ok(state
            .library
            .translations(&id, mode, lang)
            .remove(&unit_id)
            .unwrap_or(translated.sentences))
    })
    .await
}

// ---- Security (Keychain), Settings Backup/Restore & Diagnostics -----------------------------

#[tauri::command]
pub async fn keychain_status(
    state: State<'_, Arc<AppState>>,
) -> Result<crate::keychain::KeychainStatus, String> {
    let state = state.inner().clone();
    blocking(move || {
        let app_data = state
            .library
            .root()
            .parent()
            .unwrap_or_else(|| state.library.root());
        Ok(crate::keychain::status(app_data))
    })
    .await
}

#[tauri::command]
pub async fn keychain_import_legacy(
    state: State<'_, Arc<AppState>>,
) -> Result<crate::keychain::KeychainStatus, String> {
    let state = state.inner().clone();
    blocking(move || {
        let app_data = state
            .library
            .root()
            .parent()
            .unwrap_or_else(|| state.library.root());
        let _ = crate::keychain::import_legacy_keychain()?;
        Ok(crate::keychain::status(app_data))
    })
    .await
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsBackup {
    pub app: String,
    pub version: String,
    pub exported_at: u64,
    pub llm_settings: llm::Settings,
    pub zotero_settings: zotero::Settings,
    #[serde(default)]
    pub client_prefs: serde_json::Value,
}

#[tauri::command]
pub fn settings_backup_export(
    state: State<'_, Arc<AppState>>,
    client_prefs: serde_json::Value,
) -> Result<String, String> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let backup = SettingsBackup {
        app: "Readdikulus".into(),
        version: crate::update::current(),
        exported_at: now,
        llm_settings: state.llm.settings(),
        zotero_settings: state.zotero.settings(),
        client_prefs,
    };
    serde_json::to_string_pretty(&backup).map_err(|_| "Couldn't serialize settings backup".into())
}

#[tauri::command]
pub fn settings_backup_import(
    state: State<'_, Arc<AppState>>,
    json: String,
) -> Result<serde_json::Value, String> {
    let backup: SettingsBackup = serde_json::from_str(&json)
        .map_err(|_| "Invalid Readdikulus backup file (expected JSON)".to_string())?;
    state.llm.save_settings(&backup.llm_settings)?;
    state.llm.reset_switch();
    state.zotero.save_settings(&backup.zotero_settings)?;
    Ok(backup.client_prefs)
}

#[tauri::command]
pub async fn diagnostics_report(state: State<'_, Arc<AppState>>) -> Result<String, String> {
    let state = state.inner().clone();
    blocking(move || {
        let app_data = state
            .library
            .root()
            .parent()
            .unwrap_or_else(|| state.library.root());
        let kc = crate::keychain::status(app_data);
        let llm_s = state.llm.settings();
        let llm_st = llm::status(&llm_s, &state.llm);
        let z_cfg = state.zotero.config();
        let storage_sum = storage::inspect(&state.library);
        let os_ver = std::process::Command::new("sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| std::env::consts::OS.to_string());

        let mb = |b: u64| format!("{:.2} MB", b as f64 / (1024.0 * 1024.0));
        let lines = vec![
            "# Readdikulus Diagnostics Report".to_string(),
            String::new(),
            format!("- **Version**: v{}", crate::update::current()),
            "- **Bundle ID**: `app.readdikulus.desktop`".to_string(),
            format!("- **Platform**: macOS {} ({})", os_ver, std::env::consts::ARCH),
            format!("- **Data directory**: `{}`", app_data.display()),
            String::new(),
            "## Security & Credential Vault".to_string(),
            format!("- **Encrypted local vault active**: {}", kc.active),
            format!(
                "- **Stored vault accounts**: {}",
                if kc.stored_accounts.is_empty() {
                    "none".into()
                } else {
                    kc.stored_accounts.join(", ")
                }
            ),
            format!(
                "- **Legacy plaintext secret files remaining**: {}",
                kc.plaintext_files_remaining
            ),
            String::new(),
            "## AI Backend".to_string(),
            format!("- **Provider**: {:?} ({})", llm_st.provider, llm_st.label),
            format!(
                "- **Model**: {}",
                if llm_st.model.is_empty() {
                    "default"
                } else {
                    llm_st.model.as_str()
                }
            ),
            format!(
                "- **Effort**: {}",
                if llm_st.effort.is_empty() {
                    "default"
                } else {
                    llm_st.effort.as_str()
                }
            ),
            format!("- **Configured backups**: {}", llm_s.backups.len()),
            format!(
                "- **Problem**: {}",
                llm_st
                    .problem
                    .map(|p| format!("{p:?}"))
                    .unwrap_or_else(|| "none".into())
            ),
            String::new(),
            "## Zotero Integration".to_string(),
            format!("- **Configured**: {}", state.zotero.is_configured()),
            format!("- **User ID set**: {}", !z_cfg.settings.user_id.trim().is_empty()),
            format!("- **Local Zotero storage found**: {}", z_cfg.local_storage_found),
            format!("- **WebDAV configured**: {}", z_cfg.webdav_configured),
            format!("- **Auto-sync annotations**: {}", z_cfg.settings.auto_sync),
            String::new(),
            "## Local Cache & Library".to_string(),
            format!("- **Total disk usage**: {}", mb(storage_sum.total_bytes)),
            format!(
                "- **Documents**: {} ({})",
                storage_sum.documents_count,
                mb(storage_sum.documents_bytes)
            ),
            format!(
                "- **Embedded images**: {} ({})",
                storage_sum.images_count,
                mb(storage_sum.images_bytes)
            ),
            format!(
                "- **Translations**: {} ({})",
                storage_sum.translations_count,
                mb(storage_sum.translations_bytes)
            ),
            format!(
                "- **AI summaries/roadmaps**: {} ({})",
                storage_sum.ai_cache_count,
                mb(storage_sum.ai_cache_bytes)
            ),
            format!(
                "- **Annotations**: {} ({})",
                storage_sum.annotations_count,
                mb(storage_sum.annotations_bytes)
            ),
            String::new(),
            "*(No API keys, passwords, or private document contents are included in this report.)*"
                .to_string(),
        ];
        Ok(lines.join("\n"))
    })
    .await
}

#[tauri::command]
pub fn set_window_appearance(window: tauri::WebviewWindow, dark: bool) {
    #[cfg(target_os = "macos")]
    {
        crate::glass::set_window_appearance(&window, dark);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, dark);
    }
}

/// Points per inch of the screen the window is on, for showing a page at the size it is printed. Not async, so that
/// it runs on the main thread, where AppKit has to be asked.
#[tauri::command]
pub fn screen_ppi(window: tauri::WebviewWindow) -> Option<f64> {
    #[cfg(target_os = "macos")]
    {
        crate::glass::screen_ppi(&window)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        None
    }
}

/// Brings the calling window to the front.
#[tauri::command]
pub fn focus_window(window: tauri::WebviewWindow) -> Result<(), String> {
    let _ = window.unminimize();
    window.set_focus().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn prompts_list(lang: Lang) -> Result<Vec<prompts::PromptDoc>, String> {
    blocking(move || Ok(prompts::list(lang))).await
}

#[tauri::command]
pub async fn prompt_revise(
    state: State<'_, Arc<AppState>>,
    id: prompts::PromptId,
    feedback: String,
    lang: Lang,
) -> Result<prompts::PromptRevision, String> {
    let state = state.inner().clone();
    blocking(move || {
        let backend = state.backend("")?;
        prompts::revise_with_agent(id, &feedback, lang, &backend)
    })
    .await
}

#[tauri::command]
pub async fn prompt_undo(id: prompts::PromptId, lang: Lang) -> Result<prompts::PromptDoc, String> {
    blocking(move || prompts::undo(id, lang)).await
}

#[tauri::command]
pub async fn prompt_reset(id: prompts::PromptId, lang: Lang) -> Result<prompts::PromptDoc, String> {
    blocking(move || prompts::reset(id, lang)).await
}

#[tauri::command]
pub async fn prompts_reset_all(lang: Lang) -> Result<Vec<prompts::PromptDoc>, String> {
    blocking(move || prompts::reset_all(lang)).await
}

// ---- v1.2.0 Hybrid Local Semantic Search ----------------------------------------------------

#[tauri::command]
pub async fn library_search_hybrid(
    state: State<'_, Arc<AppState>>,
    query: String,
    lang: Lang,
    limit: Option<usize>,
) -> Result<Vec<hybrid::HybridHit>, String> {
    let state = state.inner().clone();
    blocking(move || Ok(hybrid::search_hybrid(&state.library, &query, lang, limit.unwrap_or(30)))).await
}

// ---- Paper resources, saved roadmaps & citation graph ----------------------------------------

#[tauri::command]
pub async fn paper_resources(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
) -> Result<Vec<resources::PaperResource>, String> {
    let state = state.inner().clone();
    blocking(move || {
        let doc = state.library.doc(&doc_id)?;
        Ok(resources::extract_resources(&doc))
    })
    .await
}

#[tauri::command]
pub async fn ai_chat_load(state: State<'_, Arc<AppState>>) -> Result<Option<String>, String> {
    let state = state.inner().clone();
    blocking(move || {
        let path = state.app_data.join("ai_chat.json");
        match std::fs::read_to_string(&path) {
            Ok(s) if !s.trim().is_empty() => Ok(Some(s)),
            _ => Ok(None),
        }
    })
    .await
}

#[tauri::command]
pub async fn ai_chat_save(
    state: State<'_, Arc<AppState>>,
    payload: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || {
        let path = state.app_data.join("ai_chat.json");
        crate::files::write_lasting(&path, payload.as_bytes()).map_err(|_| "Couldn't save AI chat history".to_string())?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn library_citation_graph(
    state: State<'_, Arc<AppState>>,
    zotero_items: Option<Vec<graph::ZoteroGraphSeed>>,
    collection_key: Option<String>,
    fetch_remote: Option<bool>,
    retry_ids: Option<Vec<String>>,
) -> Result<graph::CitationGraph, String> {
    let state = state.inner().clone();
    blocking(move || {
        let items = zotero_items.unwrap_or_default();
        let retries = retry_ids.unwrap_or_default();
        let configured = state.zotero.settings().local_dir;
        let local_dir = if configured.trim().is_empty() {
            crate::zotero::detect_local_dir().unwrap_or_default()
        } else {
            configured
        };
        Ok(graph::build_full_graph(
            &state.app_data,
            &state.library,
            &items,
            collection_key.as_deref(),
            fetch_remote.unwrap_or(false),
            &retries,
            Some(local_dir.as_str()),
        ))
    })
    .await
}

#[tauri::command]
pub async fn graph_openalex_key_status() -> Result<bool, String> {
    blocking(|| Ok(graph::openalex_key_set())).await
}

#[tauri::command]
pub async fn graph_set_openalex_key(key: String) -> Result<bool, String> {
    blocking(move || {
        graph::set_openalex_key(&key)?;
        Ok(graph::openalex_key_set())
    })
    .await
}

#[tauri::command]
pub async fn graph_add_manual_edge(
    state: State<'_, Arc<AppState>>,
    source: String,
    target: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || graph::add_manual_edge(&state.app_data, &source, &target)).await
}

#[tauri::command]
pub async fn graph_remove_manual_edge(
    state: State<'_, Arc<AppState>>,
    source: String,
    target: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || graph::remove_manual_edge(&state.app_data, &source, &target)).await
}

#[tauri::command]
pub async fn graph_set_subfield(
    state: State<'_, Arc<AppState>>,
    paper_id: String,
    subfield: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    blocking(move || graph::set_subfield_override(&state.app_data, &paper_id, &subfield)).await
}

#[tauri::command]
pub async fn graph_ai_domains_load(
    state: State<'_, Arc<AppState>>,
) -> Result<graph::AiDomainPlan, String> {
    let state = state.inner().clone();
    blocking(move || Ok(graph::load_ai_domains(&state.app_data))).await
}

#[tauri::command]
pub async fn graph_ai_classify(
    state: State<'_, Arc<AppState>>,
    papers: Vec<graph::ClassifyPaperInput>,
    lang: String,
) -> Result<graph::AiDomainPlan, String> {
    let lang = Lang::from_code(&lang).ok_or_else(|| format!("Unsupported language: {lang}"))?;
    let state = state.inner().clone();
    blocking(move || {
        let backend = state.backend("research")?;
        graph::ai_classify_domains(&state.app_data, &backend, &papers, lang)
    })
    .await
}

#[tauri::command]
pub async fn graph_custom_domains_load(
    state: State<'_, Arc<AppState>>,
) -> Result<graph::CustomDomainConfig, String> {
    let state = state.inner().clone();
    blocking(move || Ok(graph::load_custom_domains(&state.app_data))).await
}

#[tauri::command]
pub async fn graph_custom_domains_save(
    state: State<'_, Arc<AppState>>,
    config: graph::CustomDomainConfig,
) -> Result<graph::CustomDomainConfig, String> {
    let state = state.inner().clone();
    blocking(move || graph::save_custom_domains(&state.app_data, &config)).await
}

#[tauri::command]
pub async fn hot_papers_fetch(
    interval: Option<String>,
) -> Result<hotpapers::HotPapersFeed, String> {
    let iv = interval.unwrap_or_else(|| "7d".to_string());
    blocking(move || Ok(hotpapers::fetch_hot_papers(&iv))).await
}

/// Who published what at the AI venues, from CSRankings; `force` asks the site even when the copy is from today.
#[tauri::command]
pub async fn ranking_fetch(
    state: State<'_, Arc<AppState>>,
    force: bool,
) -> Result<crate::ranking::RankingData, String> {
    let state = state.inner().clone();
    blocking(move || crate::ranking::fetch(&state.app_data, force)).await
}

/// AI usage estimates: this run, all time, by model and feature, and one paper's calls.
#[tauri::command]
pub async fn usage_summary(doc_id: Option<String>, limit: Option<usize>) -> Result<crate::usage::Summary, String> {
    blocking(move || Ok(crate::usage::summary(doc_id.as_deref(), limit.unwrap_or(80).min(600)))).await
}

/// Forgets the recorded AI usage.
#[tauri::command]
pub async fn usage_clear() -> Result<(), String> {
    blocking(|| {
        crate::usage::clear();
        Ok(())
    })
    .await
}

/// Opens a paper in a window of its own (a tab dragged out of the main window). Its pieces and notes go along.
#[tauri::command]
pub async fn open_paper_window(window: tauri::WebviewWindow, app: tauri::AppHandle, doc_id: String, title: String) -> Result<(), String> {
    use std::sync::atomic::AtomicUsize;
    use tauri::{TitleBarStyle, WebviewUrl, WebviewWindowBuilder};
    static SEQ: AtomicUsize = AtomicUsize::new(1);
    let label = format!("paper-{}", SEQ.fetch_add(1, Ordering::Relaxed));
    let init = format!(
        "window.__READDIKULUS_DETACHED__ = {};",
        serde_json::json!({ "docId": doc_id, "title": title })
    );
    let win = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title(if title.trim().is_empty() { "Readdikulus" } else { title.trim() })
        .inner_size(1120.0, 840.0)
        .min_inner_size(820.0, 560.0)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .transparent(true)
        .initialization_script(&init)
        .build()
        .map_err(|e| format!("Couldn't open a new window: {e}"))?;
    crate::glass::apply_window_glass(&win);
    crate::glass::center_lights(&win);
    satellite::hand_over(&doc_id, window.label(), &label);
    Ok(())
}

/// Opens a note of a paper in a window of its own; without `note_id`, a new one.
#[tauri::command]
pub async fn open_note_window(window: tauri::WebviewWindow, doc_id: String, note_id: Option<String>, title: String) -> Result<(), String> {
    let init = format!(
        "window.__READDIKULUS_NOTE__ = {};",
        serde_json::json!({ "docId": doc_id, "noteId": note_id, "title": title })
    );
    satellite::open_note(&window, &doc_id, &title, &init)
}

/// Opens a piece of a paper in a window of its own. `at`: where, within this window.
#[tauri::command]
pub async fn open_piece_window(window: tauri::WebviewWindow, state: State<'_, Arc<AppState>>, doc_id: String, piece: serde_json::Value, at: satellite::Place) -> Result<(), String> {
    satellite::open_piece(&window, &state.library, &doc_id, piece, at)
}

/// Closes the notes of papers that are no longer in a tab of this window, and has the pieces of the papers
/// `shown` on screen, and no others.
#[tauri::command(async)]
pub fn keep_paper_windows(window: tauri::WebviewWindow, state: State<'_, Arc<AppState>>, open: Vec<String>, shown: Vec<String>) {
    use tauri::Manager;
    satellite::keep(window.app_handle(), &state.library, window.label(), &open, &shown);
}

/// From a piece's window: it has its content, which takes `height`; null to keep the height it has.
#[tauri::command(async)]
pub fn piece_ready(window: tauri::WebviewWindow, height: Option<f64>) {
    satellite::ready(&window, height);
}

#[tauri::command(async)]
pub fn piece_on_top(window: tauri::WebviewWindow, state: State<'_, Arc<AppState>>, on: bool) -> Result<(), String> {
    satellite::set_on_top(&window, &state.library, on)
}

/// A part of a page: `[left, bottom, right, top]`, as in the PDF.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSpot {
    page_index: usize,
    rect: [f64; 4],
}

/// What a held figure, table or equation shows.
#[derive(Default, serde::Serialize)]
pub struct PieceContent {
    index: Option<usize>,
    block: Option<model::Block>,
    /// Cut from the PDF; the block's own content when there is none.
    picture: Option<String>,
    /// Its caption's translation.
    translated: Vec<String>,
    /// The formulas in all of these, by number.
    math: std::collections::HashMap<usize, String>,
}

/// Draws a held figure, table or equation again from the paper. `label` finds it when the paper was read anew
/// and its blocks are others; `spot` is where it is in the PDF, when it is cut from there.
#[tauri::command]
pub async fn piece_content(
    state: State<'_, Arc<AppState>>,
    doc_id: String,
    label: String,
    block: usize,
    spot: Option<PageSpot>,
    lang: Lang,
) -> Result<PieceContent, String> {
    use base64::Engine;
    use model::Block;
    let state = state.inner().clone();
    blocking(move || {
        let library = &state.library;
        let doc = library.doc(&doc_id)?;
        let caption_of = |b: &Block| match b {
            Block::Figure { caption, .. } | Block::Table { caption, .. } => caption.clone(),
            _ => None,
        };
        let name = crate::pdflow::float_name(&label);
        let named = |i: &usize| {
            let own = doc.blocks.get(*i).and_then(caption_of).and_then(|c| crate::pdflow::float_name(c.sentences.first()?));
            name.is_some() && own == name
        };
        let index = Some(block).filter(named).or_else(|| (0..doc.blocks.len()).find(named)).or(name.is_none().then_some(block));
        let mut out = PieceContent { index, block: index.and_then(|i| doc.blocks.get(i).cloned()), ..Default::default() };
        if let Some(s) = &spot {
            let bytes = zotero::resolve_pdf_bytes_for_doc(library, &state.zotero, &doc_id)?;
            // Sharp when the window is made larger.
            let png = crate::pdfkit::Renderer::new(&bytes).and_then(|r| r.crop_at(s.page_index, s.rect, 4., true));
            out.picture = png.map(|p| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(p)));
        }
        if let Some(c) = out.block.as_ref().and_then(caption_of) {
            let kept = |m: &Mode| library.translations(&doc_id, *m, lang).remove(&c.id);
            out.translated = [Mode::Plain, Mode::Easy].iter().find_map(kept).unwrap_or_default();
        }
        let text = serde_json::to_string(&(&out.block, &out.translated)).unwrap_or_default();
        let numbers = text.split("⟦M").skip(1).filter_map(|s| s.split('⟧').next()?.parse::<usize>().ok());
        out.math = numbers.filter_map(|i| Some((i, doc.math.get(i)?.clone()))).collect();
        Ok(out)
    })
    .await
}

/// The popups of a paper, on screen and folded.
#[tauri::command(async)]
pub fn pieces_list(state: State<'_, Arc<AppState>>, doc_id: String) -> Vec<satellite::Listed> {
    satellite::list(&state.library, &doc_id)
}

/// Shows, folds or forgets popups of a paper this window shows.
#[tauri::command]
pub async fn pieces_change(window: tauri::WebviewWindow, state: State<'_, Arc<AppState>>, doc_id: String, ids: Vec<u64>, to: satellite::To) -> Result<(), String> {
    satellite::change_listed(&window, &state.library, &doc_id, &ids, to)
}

/// Puts the list of a paper's popups in the order of `ids`.
#[tauri::command(async)]
pub fn pieces_sort(app: tauri::AppHandle, state: State<'_, Arc<AppState>>, doc_id: String, ids: Vec<u64>) {
    satellite::sort_listed(&app, &state.library, &doc_id, &ids);
}

/// Small pictures of parts of pages. None for a page that is shown turned.
/// The first page of a paper, or the one asked for, `width` pixels wide: how one knows it again. Drawn from the PDF that the app or Zotero
/// (`attachment`) has on this Mac; nothing is fetched for it.
#[tauri::command]
pub async fn paper_page(state: State<'_, Arc<AppState>>, doc_id: String, attachment: Option<String>, width: f64, page: Option<usize>) -> Result<Option<String>, String> {
    use base64::Engine;
    // One after another: a list asks for many at once, and the reader comes first.
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let state = state.inner().clone();
    blocking(move || {
        let _one = ONE.held();
        let path = zotero::pdf_here(&state.library, &state.zotero, &doc_id).or_else(|| zotero::find_local_pdf(&state.zotero.settings().local_dir, &attachment?));
        let Some(bytes) = path.and_then(|p| std::fs::read(p).ok()) else { return Ok(None) };
        let jpeg = crate::pdfkit::Renderer::new(&bytes).and_then(|r| r.page(page.unwrap_or(0), width.clamp(60., 900.)));
        Ok(jpeg.map(|j| format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(j))))
    })
    .await
}

/// The first page of an arXiv paper that is not on this Mac, or null when there is no picture of it.
#[tauri::command]
pub async fn paper_front(app: tauri::AppHandle, arxiv_id: String) -> Result<Option<String>, String> {
    use base64::Engine;
    use tauri::Manager;
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("fronts");
    blocking(move || Ok(crate::fronts::front(&dir, &arxiv_id)?.map(|b| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(b))))).await
}

#[tauri::command]
pub async fn piece_thumbs(state: State<'_, Arc<AppState>>, doc_id: String, spots: Vec<PageSpot>) -> Result<Vec<Option<String>>, String> {
    use base64::Engine;
    let state = state.inner().clone();
    blocking(move || {
        let bytes = zotero::resolve_pdf_bytes_for_doc(&state.library, &state.zotero, &doc_id)?;
        let pdf = crate::pdfkit::Renderer::new(&bytes);
        let small = |s: &PageSpot| {
            let scale = (320. / (s.rect[2] - s.rect[0]).max(1.)).clamp(0.4, 2.);
            let jpeg = pdf.as_ref()?.crop_at(s.page_index, s.rect, scale, false)?;
            Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpeg)))
        };
        Ok(spots.iter().map(small).collect())
    })
    .await
}

/// From a piece's window: goes to its place in the paper.
#[tauri::command]
pub async fn piece_go_to(window: tauri::WebviewWindow, from: String) -> Result<(), String> {
    satellite::go_to(&window, &from)
}

#[cfg(test)]
mod page_tests {
    /// `PAPERS=<a papers folder> OUT=<a folder> cargo test --lib commands::page_tests::live_pages -- --exact --ignored --nocapture`:
    /// writes the first page of every paper, and how long it took. Changes nothing in the papers folder.
    #[test]
    #[ignore = "reads a library"]
    fn live_pages() {
        let out = std::path::PathBuf::from(std::env::var("OUT").expect("OUT"));
        for f in std::fs::read_dir(std::env::var("PAPERS").expect("PAPERS")).unwrap().flatten().filter(|f| f.file_name().to_string_lossy().ends_with(".source.pdf")) {
            let began = std::time::Instant::now();
            let bytes = std::fs::read(f.path()).unwrap();
            let jpeg = crate::pdfkit::Renderer::new(&bytes).and_then(|r| r.page(0, 560.));
            let name = f.file_name().to_string_lossy().replace(".source.pdf", "");
            println!("{name} {} kB {:?}", jpeg.as_ref().map_or(0, |j| j.len() / 1000), began.elapsed());
            if let Some(j) = jpeg {
                std::fs::write(out.join(format!("{name}.jpg")), j).unwrap();
            }
        }
    }
}
