//! Model backends. Every model call (translation, ask, summary, AI finder) goes through a
//! [`Backend`]: the Claude Code CLI (the default), the Codex CLI, the Antigravity CLI (`agy`),
//! the Anthropic API, the Google Gemini API, or any OpenAI-compatible API (OpenGateway, OpenAI,
//! OpenRouter, DeepSeek, a local Ollama, or a custom URL).
//!
//! The choice lives in `settings.json` in the app data folder. API keys live apart from it in
//! `keys.json` (owner-only on macOS) and are never sent back to the webview.

use crate::translate;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, mpsc};
use std::time::{Duration, Instant};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
#[serde(rename_all = "kebab-case")]
pub enum Provider {
    #[default]
    ClaudeCode,
    Codex,
    #[serde(alias = "gemini-cli")]
    Antigravity,
    Anthropic,
    Gemini,
    Openai,
}

/// OpenAI-compatible endpoints the settings offer by name. `custom` takes a base URL.
pub struct Preset {
    pub id: &'static str,
    pub name: &'static str,
    pub base: &'static str,
    pub needs_key: bool,
    /// Model used until one is picked, or empty when the user must pick one.
    pub model: &'static str,
    /// Where to create an API key, or empty.
    pub keys: &'static str,
}

pub const PRESETS: &[Preset] = &[
    Preset {
        id: "openai",
        name: "OpenAI",
        base: "https://api.openai.com/v1",
        needs_key: true,
        model: "",
        keys: "https://platform.openai.com/api-keys",
    },
    Preset {
        id: "openrouter",
        name: "OpenRouter",
        base: "https://openrouter.ai/api/v1",
        needs_key: true,
        model: "",
        keys: "https://openrouter.ai/settings/keys",
    },
    Preset {
        id: "deepseek",
        name: "DeepSeek",
        base: "https://api.deepseek.com/v1",
        needs_key: true,
        model: "",
        keys: "https://platform.deepseek.com/api_keys",
    },
    Preset {
        id: "gemini",
        name: "Google Gemini",
        base: "https://generativelanguage.googleapis.com/v1beta/openai",
        needs_key: true,
        model: "",
        keys: "https://aistudio.google.com/apikey",
    },
    Preset {
        id: "opengateway",
        name: "OpenGateway",
        base: "https://apis.opengateway.ai/v1",
        needs_key: true,
        model: "anthropic/claude-sonnet-5-5",
        keys: "https://opengateway.ai/api-keys",
    },
    Preset {
        id: "ollama",
        name: "Ollama (local)",
        base: "http://localhost:11434/v1",
        needs_key: false,
        model: "",
        keys: "",
    },
    Preset {
        id: "custom",
        name: "Custom",
        base: "",
        needs_key: false,
        model: "",
        keys: "",
    },
];

const ANTHROPIC_BASE: &str = "https://api.anthropic.com";
const ANTHROPIC_MODEL: &str = "claude-sonnet-5-6";
const ANTHROPIC_KEYS: &str = "https://console.anthropic.com/settings/keys";
/// Output budget for one Anthropic reply; a translation batch needs a few thousand tokens.
const ANTHROPIC_MAX_TOKENS: u32 = 16_000;

/// Sets how hard an Anthropic model thinks, in the form that model takes. Claude 4.6 and later decide
/// how much to think and take an effort level (a fixed budget is an error from 4.7 on); earlier ones take a
/// budget. Thinking counts as output, so the newer models also get more room.
fn set_anthropic_effort(body: &mut serde_json::Value, model: &str, effort: &str) {
    let model = model.to_ascii_lowercase();
    let numbers: Vec<u32> = model
        .split('-')
        .filter(|p| p.len() <= 2)
        .filter_map(|p| p.parse().ok())
        .collect();
    let version = (
        numbers.first().copied().unwrap_or(0),
        numbers.get(1).copied().unwrap_or(0),
    );
    if version >= (4, 6) {
        let level = match effort {
            // These models can't be told not to think; the lowest level comes closest.
            "none" => "low",
            "xhigh" if version == (4, 6) => "high",
            other => other,
        };
        body["max_tokens"] = match level {
            "xhigh" | "max" => 64_000.into(),
            _ => 32_000.into(),
        };
        if !level.is_empty() {
            body["output_config"] = serde_json::json!({ "effort": level });
        }
    } else if model.contains("sonnet") || model.contains("opus") {
        let budget = match effort {
            "low" => 1024,
            "medium" => 4096,
            "high" => 8192,
            "xhigh" | "max" => 12000,
            _ => return,
        };
        body["thinking"] = serde_json::json!({ "type": "enabled", "budget_tokens": budget });
    }
}

const GEMINI_BASE: &str = "https://generativelanguage.googleapis.com";
const GEMINI_MODEL: &str = "gemini-2.5-flash";
const GEMINI_KEYS: &str = "https://aistudio.google.com/apikey";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    pub provider: Provider,
    /// OpenAI-compatible preset id, see [`PRESETS`].
    #[serde(default = "default_preset")]
    pub preset: String,
    /// Base URL for the `custom` preset.
    #[serde(default)]
    pub base_url: String,
    /// Model per slot (see [`Settings::slot`]); a missing entry means the slot's default.
    #[serde(default)]
    pub models: HashMap<String, String>,
    /// Reasoning effort per slot (`""` = default, or `none|low|medium|high|xhigh|max`).
    #[serde(default)]
    pub efforts: HashMap<String, String>,
    /// Backup slots, in order. A call goes to the next one when the chosen backend hits a usage
    /// limit or can't run.
    #[serde(default)]
    pub backups: Vec<String>,
    /// Models of their own for some kinds of work, by role (see [`ROLES`]). A role without an entry
    /// uses the choice above.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub roles: HashMap<String, Choice>,
}

/// Kinds of work that can have a model of their own: questions about a paper, translation, the guide
/// with roadmaps and summaries, linking a paper to its code, and work across papers.
pub const ROLES: &[&str] = &["ask", "translate", "guide", "code", "research"];

/// The model of one role. An empty `model` or `effort` means the slot's default.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub slot: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: String,
}

fn default_preset() -> String {
    "openai".into()
}

impl Settings {
    /// Key and model slot of the current choice: `claude-code`, `codex`, `antigravity`,
    /// `anthropic`, `gemini`, or `openai:<preset>`.
    pub fn slot(&self) -> String {
        match self.provider {
            Provider::ClaudeCode => "claude-code".into(),
            Provider::Codex => "codex".into(),
            Provider::Antigravity => "antigravity".into(),
            Provider::Anthropic => "anthropic".into(),
            Provider::Gemini => "gemini".into(),
            Provider::Openai => format!("openai:{}", self.preset),
        }
    }

    /// These settings with `slot` chosen instead, or `None` for a slot that doesn't exist.
    pub fn with_slot(&self, slot: &str) -> Option<Settings> {
        let (provider, preset) = match slot {
            "claude-code" => (Provider::ClaudeCode, None),
            "codex" => (Provider::Codex, None),
            "antigravity" | "gemini-cli" => (Provider::Antigravity, None),
            "anthropic" => (Provider::Anthropic, None),
            "gemini" => (Provider::Gemini, None),
            _ => {
                let preset = slot.strip_prefix("openai:")?;
                PRESETS.iter().find(|p| p.id == preset)?;
                (Provider::Openai, Some(preset))
            }
        };
        let mut s = self.clone();
        s.provider = provider;
        if let Some(p) = preset {
            s.preset = p.to_string();
        }
        Some(s)
    }

    /// These settings as `role` uses them: with its own backend, model and effort when it has them.
    pub fn for_role(&self, role: &str) -> Settings {
        let own = self.roles.get(role).and_then(|c| Some((c, self.with_slot(&c.slot)?)));
        let Some((choice, mut s)) = own else {
            return self.clone();
        };
        let slot = s.slot();
        s.models.insert(slot.clone(), choice.model.clone());
        s.efforts.insert(slot, choice.effort.clone());
        s
    }

    pub fn model(&self) -> String {
        let set = self
            .models
            .get(&self.slot())
            .map(|m| m.trim())
            .unwrap_or("");
        if !set.is_empty() {
            return set.to_string();
        }
        match self.provider {
            Provider::ClaudeCode => translate::MODEL.into(),
            Provider::Anthropic => ANTHROPIC_MODEL.into(),
            Provider::Gemini => GEMINI_MODEL.into(),
            // Codex and Antigravity CLI use the account's default model unless one is picked.
            Provider::Codex | Provider::Antigravity => String::new(),
            Provider::Openai => self.preset().model.into(),
        }
    }

    /// Configured reasoning effort for the active slot, or empty for the backend's default.
    pub fn effort(&self) -> String {
        let e = self
            .efforts
            .get(&self.slot())
            .map(|v| v.trim().to_ascii_lowercase())
            .unwrap_or_default();
        if matches!(
            e.as_str(),
            "none" | "low" | "medium" | "high" | "xhigh" | "max"
        ) {
            e
        } else {
            String::new()
        }
    }

    fn preset(&self) -> &'static Preset {
        PRESETS
            .iter()
            .find(|p| p.id == self.preset)
            .unwrap_or(&PRESETS[0])
    }

    /// Base URL of the OpenAI-compatible endpoint, without a trailing slash.
    pub fn openai_base(&self) -> String {
        let p = self.preset();
        let base = if p.id == "custom" {
            self.base_url.trim()
        } else {
            p.base
        };
        base.trim_end_matches('/').to_string()
    }

    /// Web page where the user creates a key for the current choice, if it takes one.
    pub fn key_page(&self) -> Option<&'static str> {
        let page = match self.provider {
            Provider::ClaudeCode | Provider::Codex | Provider::Antigravity => "",
            Provider::Anthropic => ANTHROPIC_KEYS,
            Provider::Gemini => GEMINI_KEYS,
            Provider::Openai => self.preset().keys,
        };
        (!page.is_empty()).then_some(page)
    }

    pub fn needs_key(&self) -> bool {
        match self.provider {
            Provider::ClaudeCode | Provider::Codex | Provider::Antigravity => false,
            Provider::Anthropic | Provider::Gemini => true,
            Provider::Openai => self.preset().needs_key,
        }
    }
}

/// An address for API calls: https anywhere, or plain http to this computer. Plain http to
/// another machine (a LAN Ollama) is allowed only when no key would travel with it.
pub fn base_allowed(base: &str, with_key: bool) -> bool {
    let Ok(url) = reqwest::Url::parse(base) else {
        return false;
    };
    match url.scheme() {
        "https" => url.host_str().is_some(),
        "http" => {
            matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
                || (!with_key && url.host_str().is_some())
        }
        _ => false,
    }
}

/// Model names go to the CLIs as an argument, so keep them to plain characters.
fn model_ok(model: &str) -> bool {
    !model.starts_with('-')
        && model
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '-' | '@'))
}

const BAD_MODEL: &str = "Model names can only use letters, numbers and . _ : / - @";

/// Settings and keys on disk.
pub struct Store {
    settings_path: PathBuf,
    keys_path: PathBuf,
    /// Which backends are resting after a limit, and which one answered last. Memory only.
    switch: Arc<Mutex<Switch>>,
}

/// How long a backend that hit a usage limit or couldn't run is skipped before it is tried again.
const REST: Duration = Duration::from_secs(20 * 60);

#[derive(Default, Debug)]
pub struct Switch {
    /// Slot → (try again after, why it stopped).
    resting: HashMap<String, (Instant, String)>,
    /// By chosen slot: the backup that answered its last call and why it didn't itself. Nothing for
    /// a slot that answered.
    serving: HashMap<String, (String, String)>,
}

impl Switch {
    fn resting(&self, slot: &str) -> Option<String> {
        self.resting
            .get(slot)
            .filter(|(until, _)| Instant::now() < *until)
            .map(|(_, why)| why.clone())
    }
}

impl Store {
    pub fn new(app_data: &Path) -> Self {
        Self {
            settings_path: app_data.join("settings.json"),
            keys_path: app_data.join("keys.json"),
            switch: Arc::default(),
        }
    }

    /// Forgets resting backends and the last backup, so new settings start with the chosen one.
    pub fn reset_switch(&self) {
        *self.switch.lock().unwrap() = Switch::default();
    }

    /// The backup that answered the last call, while it is one of the saved backups.
    pub fn serving(&self, s: &Settings) -> Option<Backup> {
        let (slot, reason) = self.switch.lock().unwrap().serving.get(&s.slot()).cloned()?;
        if slot == s.slot() || !s.backups.contains(&slot) {
            return None;
        }
        let b = s.with_slot(&slot)?;
        Some(Backup {
            provider: b.provider,
            label: label(&b),
            model: b.model(),
            effort: b.effort(),
            preset: b.preset.clone(),
            reason,
        })
    }

    pub fn settings(&self) -> Settings {
        std::fs::read(&self.settings_path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save_settings(&self, s: &Settings) -> Result<(), String> {
        write_private(&self.settings_path, &serde_json::to_vec_pretty(s).unwrap())
            .map_err(|_| "Couldn't save the model settings".to_string())
    }

    fn keys(&self) -> HashMap<String, String> {
        if crate::keychain::is_active() {
            if let Some(raw) = crate::keychain::get_secret(crate::keychain::ACCOUNT_LLM_KEYS) {
                if let Ok(map) = serde_json::from_str::<HashMap<String, String>>(&raw) {
                    return map;
                }
            }
        }
        std::fs::read(&self.keys_path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn key(&self, slot: &str) -> Option<String> {
        self.keys().get(slot).filter(|k| !k.is_empty()).cloned()
    }

    /// Sets (or with `None` removes) the key of `slot`.
    pub fn set_key(&self, slot: &str, key: Option<&str>) -> Result<(), String> {
        let key = key.map(str::trim).filter(|k| !k.is_empty());
        if key.is_some_and(|k| !k.chars().all(|c| c.is_ascii_graphic())) {
            return Err(
                "That doesn't look like an API key. Paste it without spaces or line breaks".into(),
            );
        }
        let mut keys = self.keys();
        match key {
            Some(k) => keys.insert(slot.to_string(), k.to_string()),
            None => keys.remove(slot),
        };
        if crate::keychain::is_active() {
            let saved = if keys.is_empty() {
                crate::keychain::delete_secret(crate::keychain::ACCOUNT_LLM_KEYS)
            } else {
                let json = serde_json::to_string(&keys).unwrap();
                crate::keychain::set_secret(crate::keychain::ACCOUNT_LLM_KEYS, &json)
            };
            if saved.is_ok() {
                let _ = std::fs::remove_file(&self.keys_path);
                return Ok(());
            }
        }
        write_private(&self.keys_path, &serde_json::to_vec_pretty(&keys).unwrap())
            .map_err(|_| "Couldn't save the API key".to_string())
    }

    /// The last four characters of each saved key, so the settings can show which one is set.
    pub fn key_hints(&self) -> HashMap<String, String> {
        self.keys()
            .into_iter()
            .filter(|(_, k)| !k.is_empty())
            .map(|(slot, k)| {
                // A short key would be shown whole; show nothing of it instead.
                let tail: String = if k.chars().count() >= 12 {
                    let chars: Vec<char> = k.chars().collect();
                    chars[chars.len() - 4..].iter().collect()
                } else {
                    String::new()
                };
                (slot, tail)
            })
            .collect()
    }
}

/// Writes `bytes` readable by the owner only (on unix), replacing the file atomically.
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(&tmp)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    std::fs::rename(&tmp, path)
}

/// An image sent with a question (a figure from the paper): base64 data and its MIME type.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInput {
    pub media_type: String,
    pub data: String,
}

impl ImageInput {
    /// Parses a `data:image/...;base64,...` URL. Only the raster formats the model APIs accept.
    pub fn from_data_url(url: &str) -> Option<Self> {
        let rest = url.strip_prefix("data:")?;
        let (head, data) = rest.split_once(',')?;
        let media_type = head.strip_suffix(";base64")?.to_ascii_lowercase();
        if !matches!(media_type.as_str(), "image/png" | "image/jpeg" | "image/webp" | "image/gif") {
            return None;
        }
        let data = data.trim();
        (!data.is_empty()).then(|| ImageInput { media_type, data: data.to_string() })
    }

    fn data_url(&self) -> String {
        format!("data:{};base64,{}", self.media_type, self.data)
    }
}

/// Writes `images` into a call's private working folder as `figure-<n>.<ext>` and returns their
/// paths, for CLIs that take images as files rather than in the prompt.
fn write_image_files(dir: &Path, images: &[ImageInput]) -> Result<Vec<PathBuf>, String> {
    use base64::Engine;
    images
        .iter()
        .enumerate()
        .map(|(i, im)| {
            let ext = match im.media_type.as_str() {
                "image/jpeg" => "jpg",
                "image/webp" => "webp",
                "image/gif" => "gif",
                _ => "png",
            };
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(im.data.as_bytes())
                .map_err(|_| "Couldn't read the image".to_string())?;
            let file = dir.join(format!("figure-{}.{ext}", i + 1));
            std::fs::write(&file, bytes).map_err(|_| "Couldn't prepare the image".to_string())?;
            Ok(file)
        })
        .collect()
}

thread_local! {
    /// The call this thread is making may search the web (see [`Backend::complete_web`]).
    static WEB: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}
/// Read where a request is put together, on the thread that asked for it.
pub(crate) fn web_allowed() -> bool {
    WEB.with(|w| w.get())
}

/// A resolved model backend, ready to call. `Debug` leaves the key out.
#[derive(Clone)]
pub enum Backend {
    ClaudeCode {
        path: PathBuf,
        model: String,
        effort: String,
    },
    Codex {
        path: PathBuf,
        model: String,
        effort: String,
    },
    Antigravity {
        path: PathBuf,
        model: String,
        effort: String,
    },
    Anthropic {
        base: String,
        key: String,
        model: String,
        effort: String,
    },
    Gemini {
        base: String,
        key: String,
        model: String,
        effort: String,
    },
    Openai {
        base: String,
        key: Option<String>,
        model: String,
        effort: String,
    },
    /// The chosen backend, then its backups in order. `unready` says why the chosen one couldn't
    /// even be set up (it is then missing from `links`).
    Chain {
        chosen: String,
        unready: Option<String>,
        links: Vec<(String, Backend)>,
        switch: Arc<Mutex<Switch>>,
    },
}

impl std::fmt::Debug for Backend {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Backend::ClaudeCode { path, model, .. } => {
                write!(f, "ClaudeCode({}, {model})", path.display())
            }
            Backend::Codex { path, model, .. } => write!(f, "Codex({}, {model})", path.display()),
            Backend::Antigravity { path, model, .. } => {
                write!(f, "Antigravity({}, {model})", path.display())
            }
            Backend::Anthropic { base, model, .. } => write!(f, "Anthropic({base}, {model})"),
            Backend::Gemini { base, model, .. } => write!(f, "Gemini({base}, {model})"),
            Backend::Openai { base, model, .. } => write!(f, "Openai({base}, {model})"),
            Backend::Chain { links, .. } => f.debug_list().entries(links).finish(),
        }
    }
}

/// Why the current backend can't run, for the notice at the top of the app.
#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum Problem {
    Missing,
    LoggedOut,
    NoKey,
    NoModel,
    BadUrl,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub provider: Provider,
    pub label: String,
    /// The model calls use, or empty for the CLI's own default (Codex).
    pub model: String,
    /// Reasoning effort (`none|low|medium|high|xhigh|max`), or empty for default.
    pub effort: String,
    /// OpenAI-compatible preset id, so the app can show that service's mark.
    pub preset: String,
    pub problem: Option<Problem>,
    /// The backup answering calls for now, if the chosen backend stopped.
    pub backup: Option<Backup>,
    /// How many saved backups are set up and could take over.
    pub backups: usize,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    pub provider: Provider,
    pub label: String,
    pub model: String,
    pub effort: String,
    pub preset: String,
    /// Why the chosen backend didn't answer.
    pub reason: String,
}

const CODEX_MISSING: &str = "Couldn't find the Codex CLI. Install Codex or the ChatGPT app, or pick another model in Model settings";
const AGY_MISSING: &str = "Couldn't find the Antigravity CLI (agy). Install Antigravity CLI, or pick another model in Model settings";
const NO_KEY: &str = "Add an API key in Model settings";
const NO_MODEL: &str = "Pick a model in Model settings";
const BAD_URL: &str = "Add the API address in Model settings. It must start with https:// (plain http:// only for this computer or without a key)";

pub fn label(s: &Settings) -> String {
    match s.provider {
        Provider::ClaudeCode => "Claude CLI".into(),
        Provider::Codex => "Codex CLI".into(),
        Provider::Antigravity => "Antigravity CLI".into(),
        Provider::Anthropic => "Anthropic API".into(),
        Provider::Gemini => "Google Gemini".into(),
        Provider::Openai => s.preset().name.to_string(),
    }
}

/// Builds the backend for `s` without any network or login check. With backups saved, it is a
/// [`Backend::Chain`] of the chosen backend and every backup that can be set up.
pub fn backend(s: &Settings, store: &Store) -> Result<Backend, String> {
    let chosen = s.slot();
    let first = backend_one(s, store);
    let backups: Vec<(String, Backend)> = s
        .backups
        .iter()
        .filter(|slot| **slot != chosen)
        .filter_map(|slot| {
            let b = backend_one(&s.with_slot(slot)?, store).ok()?;
            Some((slot.clone(), b))
        })
        .collect();
    if backups.is_empty() {
        return first;
    }
    let (links, unready) = match first {
        Ok(b) => (vec![(chosen.clone(), b)], None),
        Err(e) => (Vec::new(), Some(e)),
    };
    Ok(Backend::Chain {
        chosen,
        unready,
        links: links.into_iter().chain(backups).collect(),
        switch: store.switch.clone(),
    })
}

/// An error after which the next backup should take over: a usage or rate limit, no credit, or
/// a backend that isn't installed, logged in or set up. Not a network hiccup or a bad reply.
pub fn switchable(err: &str) -> bool {
    let e = err.to_lowercase();
    [
        "limit",
        "out of credit",
        "key was rejected",
        "logged in",
        "couldn't find the",
        "add an api key",
        "add the api address",
        "pick a model",
    ]
    .iter()
    .any(|k| e.contains(k))
        && !e.contains("length limit")
}

/// One model call on a backend, sending reply text to the given callback.
type Call<'a> = dyn FnMut(&Backend, &mut dyn FnMut(&str)) -> Result<String, String> + 'a;

/// Runs a call down the chain: a backend resting after a limit is skipped (except the last), and
/// one that fails with a [`switchable`] error before sending any text hands over to the next.
fn run_chain(
    chosen: &str,
    unready: &Option<String>,
    links: &[(String, Backend)],
    switch: &Mutex<Switch>,
    cancel: &AtomicBool,
    call: &mut Call<'_>,
    on_delta: &mut dyn FnMut(&str),
) -> Result<String, String> {
    let mut reason = unready.clone();
    for (i, (slot, backend)) in links.iter().enumerate() {
        let last = i + 1 == links.len();
        if !last {
            if let Some(why) = switch.lock().unwrap().resting(slot) {
                reason.get_or_insert(why);
                continue;
            }
        }
        let mut sent = false;
        let result = call(backend, &mut |d: &str| {
            sent = true;
            on_delta(d);
        });
        match result {
            Ok(text) => {
                let mut sw = switch.lock().unwrap();
                sw.resting.remove(slot);
                if slot == chosen {
                    sw.serving.remove(chosen);
                } else {
                    sw.serving.insert(chosen.to_string(), (slot.clone(), reason.clone().unwrap_or_default()));
                }
                return Ok(text);
            }
            Err(e) if !last && !sent && !cancel.load(Ordering::Relaxed) && switchable(&e) => {
                switch
                    .lock()
                    .unwrap()
                    .resting
                    .insert(slot.clone(), (Instant::now() + REST, e.clone()));
                reason.get_or_insert(e);
            }
            Err(e) => return Err(e),
        }
    }
    Err(unready
        .clone()
        .unwrap_or_else(|| "No model is set up".to_string()))
}

/// The chosen backend alone, without backups.
pub fn backend_one(s: &Settings, store: &Store) -> Result<Backend, String> {
    let model = s.model();
    let effort = s.effort();
    if matches!(
        s.provider,
        Provider::ClaudeCode | Provider::Codex | Provider::Antigravity | Provider::Gemini
    ) && !model_ok(&model)
    {
        return Err(BAD_MODEL.into());
    }
    match s.provider {
        Provider::ClaudeCode => {
            let path =
                translate::find_claude().ok_or_else(|| translate::NOT_INSTALLED.to_string())?;
            Ok(Backend::ClaudeCode { path, model, effort })
        }
        Provider::Codex => {
            let path = find_codex().ok_or_else(|| CODEX_MISSING.to_string())?;
            Ok(Backend::Codex { path, model, effort })
        }
        Provider::Antigravity => {
            let path = find_antigravity().ok_or_else(|| AGY_MISSING.to_string())?;
            Ok(Backend::Antigravity { path, model, effort })
        }
        Provider::Anthropic => {
            let key = store.key(&s.slot()).ok_or_else(|| NO_KEY.to_string())?;
            Ok(Backend::Anthropic {
                base: ANTHROPIC_BASE.into(),
                key,
                model,
                effort,
            })
        }
        Provider::Gemini => {
            let key = store.key(&s.slot()).ok_or_else(|| NO_KEY.to_string())?;
            if model.is_empty() {
                return Err(NO_MODEL.into());
            }
            Ok(Backend::Gemini {
                base: GEMINI_BASE.into(),
                key,
                model,
                effort,
            })
        }
        Provider::Openai => {
            let base = s.openai_base();
            let key = store.key(&s.slot());
            if !base_allowed(&base, key.is_some()) {
                return Err(BAD_URL.into());
            }
            if key.is_none() && s.needs_key() {
                return Err(NO_KEY.into());
            }
            if model.is_empty() {
                return Err(NO_MODEL.into());
            }
            Ok(Backend::Openai {
                base,
                key,
                model,
                effort,
            })
        }
    }
}

/// Whether the current backend can run. CLIs are checked for install and login (no model call).
pub fn status(s: &Settings, store: &Store) -> Status {
    status_of(s, store, true)
}

/// The status; without `check` the CLIs, which take a moment to answer, aren't started.
pub fn status_of(s: &Settings, store: &Store, check: bool) -> Status {
    let problem = match s.provider {
        Provider::ClaudeCode | Provider::Codex | Provider::Antigravity if !check => None,
        Provider::ClaudeCode => {
            let c = translate::claude_status();
            (!c.installed)
                .then_some(Problem::Missing)
                .or((!c.logged_in).then_some(Problem::LoggedOut))
        }
        Provider::Codex => match find_codex() {
            None => Some(Problem::Missing),
            Some(p) => (!codex_logged_in(&p)).then_some(Problem::LoggedOut),
        },
        Provider::Antigravity => match find_antigravity() {
            None => Some(Problem::Missing),
            Some(p) => (!antigravity_logged_in(&p)).then_some(Problem::LoggedOut),
        },
        Provider::Anthropic => store.key(&s.slot()).is_none().then_some(Problem::NoKey),
        Provider::Gemini => {
            if store.key(&s.slot()).is_none() {
                Some(Problem::NoKey)
            } else if s.model().is_empty() {
                Some(Problem::NoModel)
            } else {
                None
            }
        }
        Provider::Openai => {
            if !base_allowed(&s.openai_base(), store.key(&s.slot()).is_some()) {
                Some(Problem::BadUrl)
            } else if s.needs_key() && store.key(&s.slot()).is_none() {
                Some(Problem::NoKey)
            } else if s.model().is_empty() {
                Some(Problem::NoModel)
            } else {
                None
            }
        }
    };
    Status {
        provider: s.provider,
        label: label(s),
        model: s.model(),
        effort: s.effort(),
        preset: s.preset.clone(),
        problem,
        backup: store.serving(s),
        backups: s
            .backups
            .iter()
            .filter(|slot| **slot != s.slot())
            .filter_map(|slot| s.with_slot(slot))
            .filter(|b| backend_one(b, store).is_ok())
            .count(),
    }
}

impl Backend {
    /// Parallel worker count suited to this backend for batch paper translation.
    pub fn recommended_workers(&self) -> usize {
        match self {
            Backend::Gemini { .. } | Backend::Anthropic { .. } | Backend::Openai { .. } => 6,
            Backend::Antigravity { .. } => 5,
            Backend::ClaudeCode { .. } | Backend::Codex { .. } => 4,
            Backend::Chain { links, .. } => links
                .first()
                .map(|(_, b)| b.recommended_workers())
                .unwrap_or(4),
        }
    }

    /// One reply for `input` under `system`.
    pub fn complete(
        &self,
        system: &str,
        input: &str,
        cancel: &AtomicBool,
    ) -> Result<String, String> {
        self.complete_inner(system, input, cancel, false, None)
    }

    /// Fast, low-reasoning JSON-oriented reply for high-throughput batch translation.
    pub fn complete_fast(
        &self,
        system: &str,
        input: &str,
        cancel: &AtomicBool,
    ) -> Result<String, String> {
        self.complete_inner(system, input, cancel, true, None)
    }

    /// A reply the model may search the web for, with a backend that can: Claude Code, Codex,
    /// Antigravity, Anthropic, Gemini and OpenRouter. Any other answers from what `input` says.
    pub fn complete_web(&self, system: &str, input: &str, cancel: &AtomicBool) -> Result<String, String> {
        if let Backend::Chain { chosen, unready, links, switch } = self {
            return run_chain(chosen, unready, links, switch, cancel, &mut |b, _| b.complete_web(system, input, cancel), &mut |_| {});
        }
        WEB.with(|w| w.set(true));
        let reply = self.stream_with_images(system, input, &[], cancel, |_| {});
        WEB.with(|w| w.set(false));
        reply
    }

    /// One call, measured in the usage ledger at the backend that answers (a chain only hands
    /// the call on, so each link measures itself).
    fn complete_inner(
        &self,
        system: &str,
        input: &str,
        cancel: &AtomicBool,
        fast_json: bool,
        agy_pool: Option<&mut Option<AgySession>>,
    ) -> Result<String, String> {
        if matches!(self, Backend::Chain { .. }) {
            return self.complete_inner_raw(system, input, cancel, fast_json, agy_pool);
        }
        crate::usage::metered(&self.usage_label(), system, input, || {
            self.complete_inner_raw(system, input, cancel, fast_json, agy_pool)
        })
    }

    /// The model name the usage ledger files a call under.
    pub fn usage_label(&self) -> String {
        let (provider, model) = match self {
            Backend::ClaudeCode { model, .. } => ("Claude CLI", model),
            Backend::Codex { model, .. } => ("Codex CLI", model),
            Backend::Antigravity { model, .. } => ("Antigravity CLI", model),
            Backend::Anthropic { model, .. } => ("Anthropic", model),
            Backend::Gemini { model, .. } => ("Gemini", model),
            Backend::Openai { model, .. } => ("OpenAI-compatible", model),
            Backend::Chain { chosen, .. } => return chosen.clone(),
        };
        if model.trim().is_empty() {
            provider.to_string()
        } else {
            format!("{provider} · {model}")
        }
    }

    fn complete_inner_raw(
        &self,
        system: &str,
        input: &str,
        cancel: &AtomicBool,
        fast_json: bool,
        mut agy_pool: Option<&mut Option<AgySession>>,
    ) -> Result<String, String> {
        match self {
            Backend::ClaudeCode {
                path,
                model,
                effort,
            } => {
                translate::run_claude_with(path, model, effort, system, input, cancel)
            }
            Backend::Antigravity {
                path,
                model,
                effort,
            } => {
                if let Some(slot) = agy_pool.as_deref_mut() {
                    run_antigravity_pooled(
                        slot, path, model, effort, system, input, fast_json, cancel,
                    )
                } else {
                    run_antigravity(
                        path,
                        model,
                        effort,
                        system,
                        input,
                        &[],
                        fast_json,
                        cancel,
                        |_| {},
                    )
                }
            }
            Backend::Gemini {
                base,
                key,
                model,
                effort,
            } => run_gemini(
                base,
                key,
                model,
                effort,
                system,
                input,
                &[],
                fast_json,
                cancel,
                |_| {},
            ),
            Backend::Chain {
                chosen,
                unready,
                links,
                switch,
            } => run_chain(
                chosen,
                unready,
                links,
                switch,
                cancel,
                &mut |b, _| b.complete_inner(system, input, cancel, fast_json, agy_pool.as_deref_mut()),
                &mut |_| {},
            ),
            _ => self.stream(system, input, cancel, |_| {}),
        }
    }

    /// Like [`Backend::complete`], calling `on_delta` with each piece as it arrives. Codex
    /// delivers its answer in one piece at the end.
    pub fn stream(
        &self,
        system: &str,
        input: &str,
        cancel: &AtomicBool,
        on_delta: impl FnMut(&str),
    ) -> Result<String, String> {
        self.stream_with_images(system, input, &[], cancel, on_delta)
    }

    /// [`Backend::stream`] with images sent alongside `input`. A model that can't take images
    /// fails with the provider's error before sending any text; the caller then asks without them.
    pub fn stream_with_images(
        &self,
        system: &str,
        input: &str,
        images: &[ImageInput],
        cancel: &AtomicBool,
        on_delta: impl FnMut(&str),
    ) -> Result<String, String> {
        if matches!(self, Backend::Chain { .. }) {
            return self.stream_raw(system, input, images, cancel, on_delta);
        }
        crate::usage::metered(&self.usage_label(), system, input, || {
            self.stream_raw(system, input, images, cancel, on_delta)
        })
    }

    fn stream_raw(
        &self,
        system: &str,
        input: &str,
        images: &[ImageInput],
        cancel: &AtomicBool,
        mut on_delta: impl FnMut(&str),
    ) -> Result<String, String> {
        match self {
            Backend::Chain {
                chosen,
                unready,
                links,
                switch,
            } => run_chain(
                chosen,
                unready,
                links,
                switch,
                cancel,
                &mut |b, f| b.stream_with_images(system, input, images, cancel, f),
                &mut on_delta,
            ),
            Backend::ClaudeCode {
                path,
                model,
                effort,
            } => {
                translate::run_claude_stream(path, model, effort, system, input, images, cancel, on_delta)
            }
            Backend::Codex {
                path,
                model,
                effort,
            } => run_codex(path, model, effort, system, input, images, cancel, on_delta),
            Backend::Antigravity {
                path,
                model,
                effort,
            } => run_antigravity(path, model, effort, system, input, images, false, cancel, on_delta),
            Backend::Anthropic {
                base,
                key,
                model,
                effort,
            } => {
                let content = if images.is_empty() {
                    serde_json::Value::String(input.to_string())
                } else {
                    let mut parts: Vec<serde_json::Value> = images
                        .iter()
                        .map(|im| {
                            serde_json::json!({
                                "type": "image",
                                "source": { "type": "base64", "media_type": im.media_type, "data": im.data },
                            })
                        })
                        .collect();
                    parts.push(serde_json::json!({ "type": "text", "text": input }));
                    serde_json::Value::Array(parts)
                };
                let mut body = serde_json::json!({
                    "model": model,
                    "max_tokens": ANTHROPIC_MAX_TOKENS,
                    "system": system,
                    "messages": [{ "role": "user", "content": content }],
                    "stream": true,
                });
                set_anthropic_effort(&mut body, model, effort);
                if web_allowed() {
                    body["tools"] = serde_json::json!([{ "type": "web_search_20250305", "name": "web_search", "max_uses": 5 }]);
                }
                let req = |http: &reqwest::blocking::Client| {
                    http.post(format!("{base}/v1/messages"))
                        .header("x-api-key", key)
                        .header("anthropic-version", "2023-06-01")
                        .header(reqwest::header::CONTENT_TYPE, "application/json")
                        .body(body.to_string())
                };
                run_sse(req, parse_anthropic, true, cancel, on_delta)
            }
            Backend::Gemini {
                base,
                key,
                model,
                effort,
            } => run_gemini(
                base, key, model, effort, system, input, images, false, cancel, on_delta,
            ),
            Backend::Openai {
                base,
                key,
                model,
                effort,
            } => {
                let user_content = if images.is_empty() {
                    serde_json::Value::String(input.to_string())
                } else {
                    let mut parts: Vec<serde_json::Value> = images
                        .iter()
                        .map(|im| serde_json::json!({ "type": "image_url", "image_url": { "url": im.data_url() } }))
                        .collect();
                    parts.push(serde_json::json!({ "type": "text", "text": input }));
                    serde_json::Value::Array(parts)
                };
                let mut body = serde_json::json!({
                    "model": model,
                    "messages": [
                        { "role": "system", "content": system },
                        { "role": "user", "content": user_content },
                    ],
                    "stream": true,
                });
                let lower = model.to_ascii_lowercase();
                let supports_effort = lower.contains("o1")
                    || lower.contains("o3")
                    || lower.contains("o4")
                    || lower.contains("gpt-5")
                    || lower.contains("codex");
                if !effort.is_empty() && supports_effort {
                    let eff = match effort.as_str() {
                        "none" => "low",
                        "max" => "high",
                        other => other,
                    };
                    body["reasoning_effort"] = serde_json::Value::String(eff.into());
                }
                if web_allowed() && base.starts_with("https://openrouter.ai/") {
                    body["plugins"] = serde_json::json!([{ "id": "web", "max_results": 5 }]);
                }
                let req = |http: &reqwest::blocking::Client| {
                    let mut r = http
                        .post(format!("{base}/chat/completions"))
                        .header(reqwest::header::CONTENT_TYPE, "application/json")
                        .body(body.to_string());
                    if let Some(k) = key {
                        r = r.bearer_auth(k);
                    }
                    if base.starts_with("https://openrouter.ai/") {
                        r = r
                            .header("HTTP-Referer", "https://sionic-ai.github.io/openpaper/")
                            .header("X-Title", "OpenPaper");
                    }
                    r
                };
                run_sse(req, parse_openai, false, cancel, on_delta)
            }
        }
    }
}

// ---- Per-worker reusable translation session ------------------------------------------------

/// Reusable worker state for batch translation. Keeps a warm `agy` process alive across batches
/// so workers avoid paying the 3–4s CLI startup cost on every batch.
pub struct WorkerSession<'a> {
    backend: &'a Backend,
    agy: Option<AgySession>,
}

impl<'a> WorkerSession<'a> {
    pub fn new(backend: &'a Backend) -> Self {
        Self { backend, agy: None }
    }

    pub fn complete_fast(
        &mut self,
        system: &str,
        input: &str,
        cancel: &AtomicBool,
    ) -> Result<String, String> {
        self.backend
            .complete_inner(system, input, cancel, true, Some(&mut self.agy))
    }

    /// Drops any warm child session (for instance after a malformed reply).
    pub fn reset(&mut self) {
        self.agy = None;
    }
}

// ---- HTTP APIs ------------------------------------------------------------------------------

fn run_gemini(
    base: &str,
    key: &str,
    model: &str,
    effort: &str,
    system: &str,
    input: &str,
    images: &[ImageInput],
    fast_json: bool,
    cancel: &AtomicBool,
    on_delta: impl FnMut(&str),
) -> Result<String, String> {
    let mut parts: Vec<serde_json::Value> = images
        .iter()
        .map(|im| serde_json::json!({ "inline_data": { "mime_type": im.media_type, "data": im.data } }))
        .collect();
    parts.push(serde_json::json!({ "text": input }));
    let mut body = serde_json::json!({
        "systemInstruction": {
            "parts": [{ "text": system }]
        },
        "contents": [
            { "role": "user", "parts": parts }
        ]
    });
    let lower = model.to_ascii_lowercase();
    let mut cfg = serde_json::Map::new();
    if fast_json {
        cfg.insert(
            "responseMimeType".into(),
            serde_json::Value::String("application/json".into()),
        );
    }
    if lower.starts_with("gemini-2.5-") {
        let budget = match effort {
            "none" => Some(if lower.starts_with("gemini-2.5-pro") { 128 } else { 0 }),
            "low" => Some(1024),
            "medium" => Some(8192),
            "high" => Some(16384),
            "xhigh" | "max" => Some(24576),
            _ if fast_json => Some(if lower.starts_with("gemini-2.5-pro") { 128 } else { 0 }),
            _ => None,
        };
        if let Some(b) = budget {
            cfg.insert(
                "thinkingConfig".into(),
                serde_json::json!({ "thinkingBudget": b }),
            );
        }
    }
    if web_allowed() {
        body["tools"] = serde_json::json!([{ "google_search": {} }]);
    }
    if !cfg.is_empty() {
        body["generationConfig"] = serde_json::Value::Object(cfg);
    }
    let url = format!("{base}/v1beta/models/{model}:streamGenerateContent?alt=sse");
    let req = |http: &reqwest::blocking::Client| {
        http.post(&url)
            .header("x-goog-api-key", key)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body.to_string())
    };
    run_sse(req, parse_gemini, false, cancel, on_delta)
}

fn http() -> Result<reqwest::blocking::Client, String> {
    static CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    if let Some(c) = CLIENT.get() {
        return Ok(c.clone());
    }
    let c = reqwest::blocking::Client::builder()
        .user_agent(concat!("openpaper/", env!("CARGO_PKG_VERSION")))
        // An API key must never follow a redirect to another host.
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(translate::TIMEOUT)
        .build()
        .map_err(|_| "Couldn't start a network connection".to_string())?;
    Ok(CLIENT.get_or_init(|| c).clone())
}

/// One parsed `data:` line of a server-sent event stream.
#[derive(Debug, PartialEq)]
enum Event {
    Text(String),
    Error(String),
    Done,
    Other,
}

fn parse_anthropic(data: &str) -> Event {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(data) else {
        return Event::Other;
    };
    match v["type"].as_str() {
        Some("content_block_delta") if v["delta"]["type"] == "text_delta" => {
            Event::Text(v["delta"]["text"].as_str().unwrap_or_default().to_string())
        }
        Some("message_delta") if v["delta"]["stop_reason"] == "max_tokens" => {
            Event::Error(CUT_OFF.into())
        }
        Some("message_stop") => Event::Done,
        Some("error") => Event::Error(
            v["error"]["message"]
                .as_str()
                .unwrap_or("error")
                .to_string(),
        ),
        _ => Event::Other,
    }
}

fn parse_openai(data: &str) -> Event {
    if data.trim() == "[DONE]" {
        return Event::Done;
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(data) else {
        return Event::Other;
    };
    if let Some(msg) = v["error"]["message"].as_str() {
        return Event::Error(msg.to_string());
    }
    if v["choices"][0]["finish_reason"] == "length" {
        return Event::Error(CUT_OFF.into());
    }
    match v["choices"][0]["delta"]["content"].as_str() {
        Some(t) if !t.is_empty() => Event::Text(t.to_string()),
        _ => Event::Other,
    }
}

/// Parses one `data:` line from Google Gemini's `streamGenerateContent?alt=sse` endpoint.
/// Skips thinking parts (`"thought": true`) so JSON translation outputs stay clean.
fn parse_gemini(data: &str) -> Event {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(data) else {
        return Event::Other;
    };
    if let Some(msg) = v["error"]["message"].as_str() {
        return Event::Error(msg.to_string());
    }
    let candidate = &v["candidates"][0];
    let mut text = String::new();
    if let Some(parts) = candidate["content"]["parts"].as_array() {
        for p in parts {
            if p["thought"].as_bool() == Some(true) {
                continue;
            }
            if let Some(t) = p["text"].as_str() {
                text.push_str(t);
            }
        }
    }
    if !text.is_empty() {
        return Event::Text(text);
    }
    if candidate["finishReason"].as_str() == Some("MAX_TOKENS") {
        return Event::Error(CUT_OFF.into());
    }
    Event::Other
}

const CUT_OFF: &str = "the reply was cut off at the model's length limit";

const DROPPED: &str = "the connection dropped before the reply finished";

/// A short, plain message for a failed API request.
fn http_error(status: u16, body: &str) -> String {
    let detail = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| {
            v["error"]["message"]
                .as_str()
                .or(v["message"].as_str())
                .map(str::to_string)
        })
        .map(|m| {
            let m: String = m.chars().take(200).collect();
            format!(": {m}")
        })
        .unwrap_or_default();
    match status {
        401 | 403 => format!("The API key was rejected. Check it in Model settings{detail}"),
        402 => format!("The API account is out of credit{detail}"),
        404 => format!("The API address or model wasn't found. Check Model settings{detail}"),
        429 => format!("The API rate limit was reached. Wait a moment and try again{detail}"),
        _ => format!("The API request failed (HTTP {status}){detail}"),
    }
}

/// Sends the request (retrying rate limits and overloads twice), then reads the event stream.
/// `needs_done`: the stream always ends with a final event (Anthropic), so ending without one
/// means the connection dropped.
fn run_sse(
    request: impl Fn(&reqwest::blocking::Client) -> reqwest::blocking::RequestBuilder,
    parse: fn(&str) -> Event,
    needs_done: bool,
    cancel: &AtomicBool,
    mut on_delta: impl FnMut(&str),
) -> Result<String, String> {
    let http = http()?;
    let mut waits = [Duration::from_secs(2), Duration::from_secs(6)].into_iter();
    let response = loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("Canceled".into());
        }
        let r = request(&http).send().map_err(|e| {
            if e.is_timeout() {
                "The API didn't answer in time".to_string()
            } else {
                "Couldn't reach the API. Check your connection and the address in Model settings"
                    .to_string()
            }
        })?;
        let code = r.status().as_u16();
        if r.status().is_success() {
            break r;
        }
        let retry = matches!(code, 429 | 500 | 502 | 503 | 529);
        match waits.next().filter(|_| retry) {
            Some(wait) => {
                let until = Instant::now() + wait;
                while Instant::now() < until {
                    if cancel.load(Ordering::Relaxed) {
                        return Err("Canceled".into());
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
            None => return Err(http_error(code, &r.text().unwrap_or_default())),
        }
    };
    let (tx, rx) = mpsc::channel::<Event>();
    std::thread::spawn(move || {
        let mut read = 0usize;
        for line in std::io::BufReader::new(response).lines() {
            let Ok(line) = line else {
                let _ = tx.send(Event::Error(DROPPED.into()));
                return;
            };
            read += line.len();
            if read > translate::MAX_OUTPUT {
                let _ = tx.send(Event::Error("the reply was too long".into()));
                return;
            }
            let Some(data) = line.strip_prefix("data:") else {
                continue;
            };
            let ev = parse(data.trim_start());
            if ev != Event::Other && tx.send(ev).is_err() {
                break;
            }
        }
    });
    let started = Instant::now();
    let mut text = String::new();
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("Canceled".into());
        }
        if started.elapsed() > translate::TIMEOUT {
            return Err("The API didn't finish in time".into());
        }
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(Event::Text(t)) => {
                text.push_str(&t);
                on_delta(&t);
            }
            Ok(Event::Error(m)) => {
                return Err(format!(
                    "The API stopped with an error: {}",
                    m.chars().take(200).collect::<String>()
                ));
            }
            Ok(Event::Done) => break,
            Ok(Event::Other) | Err(mpsc::RecvTimeoutError::Timeout) => {}
            // OpenAI-compatible servers sometimes close the stream without `[DONE]`.
            Err(mpsc::RecvTimeoutError::Disconnected) if !needs_done => break,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(format!("The API stopped with an error: {DROPPED}"));
            }
        }
    }
    if text.trim().is_empty() {
        return Err("The API sent back an empty reply".into());
    }
    Ok(text)
}

/// Model ids the endpoint lists, sorted. Uses the saved key of the current slot.
/// One choice in the model picker. `name` and `note` are set when the source has them (Codex).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ModelOption {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// The reasoning efforts it takes, when the source says so (Codex).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<String>,
}

impl ModelOption {
    fn id(id: String) -> Self {
        ModelOption {
            id,
            name: None,
            note: None,
            efforts: Vec::new(),
        }
    }
}

/// Models to pick from: the API's model list, Codex's local cache, or Antigravity CLI's
/// `agy models` list. Claude Code has a fixed list in the app.
pub fn models(s: &Settings, store: &Store) -> Result<Vec<ModelOption>, String> {
    if s.provider == Provider::Codex {
        return Ok(codex_models());
    }
    if s.provider == Provider::Antigravity {
        let Some(path) = find_antigravity() else {
            return Err(AGY_MISSING.into());
        };
        return antigravity_models(&path);
    }
    let http = http()?;
    let key = store.key(&s.slot());
    let req = match s.provider {
        Provider::Anthropic => {
            let key = key.ok_or_else(|| NO_KEY.to_string())?;
            http.get(format!("{ANTHROPIC_BASE}/v1/models?limit=100"))
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01")
        }
        Provider::Gemini => {
            let key = key.ok_or_else(|| NO_KEY.to_string())?;
            let r = http
                .get(format!("{GEMINI_BASE}/v1beta/models?pageSize=200"))
                .header("x-goog-api-key", key)
                .timeout(Duration::from_secs(20))
                .send()
                .map_err(|_| {
                    "Couldn't reach the API. Check your connection and the address".to_string()
                })?;
            let code = r.status().as_u16();
            let body = r.text().unwrap_or_default();
            if !(200..300).contains(&code) {
                return Err(http_error(code, &body));
            }
            return Ok(gemini_model_list(&body));
        }
        Provider::Openai => {
            let base = s.openai_base();
            if !base_allowed(&base, key.is_some()) {
                return Err(BAD_URL.into());
            }
            let mut r = http.get(format!("{base}/models"));
            if let Some(k) = key {
                r = r.bearer_auth(k);
            }
            r
        }
        _ => return Ok(Vec::new()),
    };
    let r = req
        .timeout(Duration::from_secs(20))
        .send()
        .map_err(|_| "Couldn't reach the API. Check your connection and the address".to_string())?;
    let code = r.status().as_u16();
    let body = r.text().unwrap_or_default();
    if !(200..300).contains(&code) {
        return Err(http_error(code, &body));
    }
    let mut ids = model_ids(&body);
    ids.sort();
    ids.dedup();
    Ok(ids.into_iter().map(ModelOption::id).collect())
}

/// `{"data": [{"id": ...}]}` (OpenAI, Anthropic, OpenRouter) or `{"models": [{"name": ...}]}`.
/// Skips entries a gateway marks as not for chat (`endpoints` without `chat_completions`, such as
/// image or embedding models) or as no longer served (`status` other than `active`).
fn model_ids(body: &str) -> Vec<String> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else {
        return Vec::new();
    };
    let list = v["data"].as_array().or(v["models"].as_array());
    list.map(|items| {
        items
            .iter()
            .filter(|m| {
                m["endpoints"]
                    .as_array()
                    .is_none_or(|e| e.iter().any(|e| e == "chat_completions"))
            })
            .filter(|m| m["status"].as_str().is_none_or(|s| s == "active"))
            .filter_map(|m| m["id"].as_str().or(m["name"].as_str()))
            .map(|id| id.trim_start_matches("models/").to_string())
            .collect()
    })
    .unwrap_or_default()
}

/// Parses Google Gemini's `/v1beta/models` response, keeping models that support `generateContent`
/// and aren't embedding/imagen/veo/tts models.
fn gemini_model_list(body: &str) -> Vec<ModelOption> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else {
        return Vec::new();
    };
    let Some(items) = v["models"].as_array() else {
        return Vec::new();
    };
    let mut out: Vec<ModelOption> = items
        .iter()
        .filter(|m| {
            m["supportedGenerationMethods"]
                .as_array()
                .is_some_and(|methods| methods.iter().any(|x| x == "generateContent"))
        })
        .filter_map(|m| {
            let raw = m["name"].as_str()?;
            let id = raw.trim_start_matches("models/").to_string();
            let lower = id.to_ascii_lowercase();
            if !model_ok(&id)
                || lower.contains("embedding")
                || lower.contains("imagen")
                || lower.contains("veo")
                || lower.contains("tts")
                || lower.contains("aqa")
            {
                return None;
            }
            let name = m["displayName"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            let note = m["description"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(120).collect());
            Some(ModelOption { id, name, note, efforts: Vec::new() })
        })
        .collect();
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out.dedup_by(|a, b| a.id == b.id);
    out
}

// ---- Codex CLI ------------------------------------------------------------------------------

fn codex_home() -> Option<PathBuf> {
    if let Some(v) = std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(v));
    }
    let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(home).map(|h| PathBuf::from(h).join(".codex"))
}

/// Models Codex shows in its own picker, from `models_cache.json` in the Codex home. Empty when
/// Codex hasn't fetched the list yet; the picker then offers only the default and a typed name.
fn codex_models() -> Vec<ModelOption> {
    codex_home()
        .and_then(|h| std::fs::read_to_string(h.join("models_cache.json")).ok())
        .map(|body| codex_model_list(&body))
        .unwrap_or_default()
}

/// The efforts a model in Codex's list takes, out of those the app offers.
fn codex_efforts(model: &serde_json::Value) -> Vec<String> {
    let levels: Vec<&str> = model["supported_reasoning_levels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|l| l["effort"].as_str().or(l.as_str()))
        .collect();
    EFFORT_SUFFIXES.iter().filter(|e| levels.contains(e)).map(|e| e.to_string()).collect()
}

/// `effort` if `model` takes it, else the nearest one below, else its lowest. For a model Codex says
/// nothing about, `max` and `none` become the levels every version knows.
fn codex_effort(effort: &str, takes: &[String]) -> String {
    let rank = |e: &str| EFFORT_SUFFIXES.iter().position(|x| *x == e);
    let Some(want) = rank(effort) else { return String::new() };
    if takes.is_empty() {
        return match effort {
            "none" => "low",
            "max" => "xhigh",
            other => other,
        }
        .into();
    }
    let fits = takes.iter().filter(|e| rank(e).is_some_and(|r| r <= want)).max_by_key(|e| rank(e));
    fits.or(takes.first()).cloned().unwrap_or_default()
}

fn codex_model_list(body: &str) -> Vec<ModelOption> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else {
        return Vec::new();
    };
    let Some(items) = v["models"].as_array() else {
        return Vec::new();
    };
    let text = |m: &serde_json::Value, k: &str| {
        m[k].as_str()
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(String::from)
    };
    items
        .iter()
        .filter(|m| m["visibility"].as_str() == Some("list"))
        .filter_map(|m| {
            let id = text(m, "slug")?;
            model_ok(&id).then(|| ModelOption {
                name: text(m, "display_name"),
                note: text(m, "description"),
                efforts: codex_efforts(m),
                id,
            })
        })
        .collect()
}

pub fn find_codex() -> Option<PathBuf> {
    codex_candidates()
        .into_iter()
        .find(|p| translate::is_program(p))
}

fn codex_candidates() -> Vec<PathBuf> {
    let mut c: Vec<PathBuf> = Vec::new();
    if let Some(h) = std::env::var_os("HOME").map(PathBuf::from) {
        c.push(h.join(".local/bin/codex"));
        c.push(h.join(".npm-global/bin/codex"));
    }
    c.push("/opt/homebrew/bin/codex".into());
    c.push("/usr/local/bin/codex".into());
    if let Some(path) = std::env::var_os("PATH") {
        c.extend(std::env::split_paths(&path).map(|d| d.join("codex")));
    }
    // The ChatGPT desktop app ships the Codex CLI.
    c.push("/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex".into());
    c
}

/// Same cleared environment as the Claude CLI, plus `CODEX_HOME` when the user moved it.
fn codex_command(codex: &Path, tmp: Option<&Path>) -> Command {
    let mut cmd = Command::new(codex);
    translate::scrub_env(&mut cmd, codex, tmp);
    if let Some(v) = std::env::var_os("CODEX_HOME") {
        cmd.env("CODEX_HOME", v);
    }
    cmd
}

/// `codex login status` exits 0 when logged in. No model call.
fn codex_logged_in(codex: &Path) -> bool {
    codex_command(codex, None)
        .args(["login", "status"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// Codex features that give the agent tools: a shell, code execution, file patches, ChatGPT
/// connectors, plugins, sub-agents, a browser, computer use. Paper text is untrusted, so every
/// one this Codex version has is turned off, leaving a plain model call.
const CODEX_TOOLS: &[&str] = &[
    "shell_tool",
    "unified_exec",
    "code_mode_host",
    "apps",
    "plugins",
    "remote_plugin",
    "multi_agent",
    "collaboration_modes",
    "image_generation",
    "browser_use",
    "browser_use_external",
    "in_app_browser",
    "computer_use",
    "hooks",
    "skill_search",
    "view_image",
    "tool_suggest",
    "goals",
    "sleep_tool",
];

const CODEX_UNSAFE: &str = "This Codex version's tools can't be turned off, so OpenPaper won't send it paper text. Update Codex, or pick another model in Model settings";

type Features = std::collections::HashSet<String>;

/// Feature names this Codex knows (`codex features list`), cached per binary. Unknown names in
/// `--disable` make Codex refuse to start.
fn codex_features(codex: &Path) -> Option<Features> {
    use std::sync::{Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Features>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(f) = cache.lock().unwrap().get(codex) {
        return Some(f.clone());
    }
    let out = codex_command(codex, None)
        .args(["features", "list"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    let names: Features = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| l.split_whitespace().next())
        .map(str::to_string)
        .collect();
    cache
        .lock()
        .unwrap()
        .insert(codex.to_path_buf(), names.clone());
    Some(names)
}

/// `--disable` arguments for every tool feature this Codex has. `None` when even its shell
/// can't be named, so it can't be locked down.
fn codex_lockdown(features: &Features) -> Option<Vec<String>> {
    if !features.contains("shell_tool") {
        return None;
    }
    Some(
        CODEX_TOOLS
            .iter()
            .filter(|f| features.contains(**f))
            .flat_map(|f| ["--disable".to_string(), (*f).to_string()])
            .collect(),
    )
}

/// Codex has no system prompt option, so the instructions go first in the prompt.
fn codex_prompt(system: &str, input: &str) -> String {
    format!("<instructions>\n{system}\n</instructions>\n\n{input}")
}

#[derive(Debug, PartialEq)]
enum CodexLine {
    Message(String),
    Failed(String),
    Other,
}

fn parse_codex_line(line: &str) -> CodexLine {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
        return CodexLine::Other;
    };
    match v["type"].as_str() {
        Some("item.completed") if v["item"]["type"] == "agent_message" => {
            CodexLine::Message(v["item"]["text"].as_str().unwrap_or_default().to_string())
        }
        Some("turn.failed") => CodexLine::Failed(
            v["error"]["message"]
                .as_str()
                .unwrap_or("turn failed")
                .to_string(),
        ),
        // Top-level `error` events include retries Codex recovers from; only a failed turn counts.
        _ => CodexLine::Other,
    }
}

const CODEX_FAILED: &str =
    "Codex failed. Check that you are logged in (run `codex login`) and within your usage limit";

/// `codex exec` in an empty private folder: read-only sandbox, no user config or rules, no
/// saved session. The last agent message is the reply.
fn run_codex(
    codex: &Path,
    model: &str,
    effort: &str,
    system: &str,
    input: &str,
    images: &[ImageInput],
    cancel: &AtomicBool,
    mut on_delta: impl FnMut(&str),
) -> Result<String, String> {
    let lockdown = codex_features(codex)
        .as_ref()
        .and_then(codex_lockdown)
        .ok_or_else(|| CODEX_UNSAFE.to_string())?;
    let dir = translate::private_dir()?;
    let mut cmd = codex_command(codex, Some(&dir));
    cmd.current_dir(&dir)
        .args(lockdown)
        .args(["-c", if web_allowed() { "web_search=\"live\"" } else { "web_search=\"disabled\"" }]);
    let takes = if effort.is_empty() {
        Vec::new()
    } else {
        codex_models().into_iter().find(|m| m.id == model).map(|m| m.efforts).unwrap_or_default()
    };
    let codex_effort = codex_effort(effort, &takes);
    if !codex_effort.is_empty() {
        cmd.args(["-c", &format!("model_reasoning_effort=\"{codex_effort}\"")]);
    }
    cmd.args([
            "exec",
            "--json",
            "--ephemeral",
            "--skip-git-repo-check",
            "--ignore-user-config",
            "--ignore-rules",
            "--sandbox",
            "read-only",
            "--color",
            "never",
        ]);
    cmd.arg("--cd").arg(&dir);
    if !model.is_empty() {
        cmd.args(["--model", model]);
    }
    // Figures go in as files in the private working directory (`codex exec --image`).
    for file in write_image_files(&dir, images)? {
        cmd.arg("--image").arg(file);
    }
    cmd.arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let result = (|| {
        let mut child = cmd.spawn().map_err(|_| "Couldn't run Codex".to_string())?;
        let mut stdin = child.stdin.take().expect("piped stdin");
        let payload = codex_prompt(system, input).into_bytes();
        let writer = std::thread::spawn(move || {
            let _ = stdin.write_all(&payload);
        });
        let stdout = child.stdout.take().expect("piped stdout");
        let (tx, rx) = mpsc::channel::<CodexLine>();
        let reader = std::thread::spawn(move || {
            let mut read = 0usize;
            for line in std::io::BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                read += line.len();
                if read > translate::MAX_OUTPUT {
                    break;
                }
                let parsed = parse_codex_line(&line);
                if parsed != CodexLine::Other && tx.send(parsed).is_err() {
                    break;
                }
            }
        });
        let started = Instant::now();
        let mut last: Option<String> = None;
        let mut failed: Option<String> = None;
        loop {
            if cancel.load(Ordering::Relaxed) || started.elapsed() > translate::TIMEOUT {
                let _ = child.kill();
                let _ = child.wait();
                let _ = writer.join();
                let _ = reader.join();
                return Err(if cancel.load(Ordering::Relaxed) {
                    "Canceled".into()
                } else {
                    "Codex timed out".into()
                });
            }
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(CodexLine::Message(m)) => last = Some(m),
                Ok(CodexLine::Failed(m)) => failed = Some(m),
                Ok(CodexLine::Other) | Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        let status = child
            .wait()
            .map_err(|_| "Couldn't check on Codex".to_string())?;
        let _ = writer.join();
        let _ = reader.join();
        if let Some(m) = failed {
            return Err(format!(
                "Codex failed: {}",
                m.chars().take(200).collect::<String>()
            ));
        }
        match last.filter(|m| !m.trim().is_empty()) {
            Some(m) if status.success() => {
                on_delta(&m);
                Ok(m)
            }
            _ => Err(CODEX_FAILED.into()),
        }
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

// ---- Antigravity CLI (`agy`) ----------------------------------------------------------------

pub fn find_antigravity() -> Option<PathBuf> {
    antigravity_candidates()
        .into_iter()
        .find(|p| translate::is_program(p))
}

fn antigravity_candidates() -> Vec<PathBuf> {
    let mut c: Vec<PathBuf> = Vec::new();
    if let Some(h) = std::env::var_os("HOME").map(PathBuf::from) {
        c.push(h.join(".local/bin/agy"));
        c.push(h.join(".npm-global/bin/agy"));
    }
    c.push("/opt/homebrew/bin/agy".into());
    c.push("/usr/local/bin/agy".into());
    if let Some(path) = std::env::var_os("PATH") {
        c.extend(std::env::split_paths(&path).map(|d| d.join("agy")));
    }
    c
}

fn agy_command(agy: &Path, tmp: Option<&Path>) -> Command {
    let mut cmd = Command::new(agy);
    translate::scrub_env(&mut cmd, agy, tmp);
    cmd
}

/// `agy login --status` exits 0 when signed in, 1 otherwise. Cached for 60s so window focus
/// events never spawn a slow CLI subprocess repeatedly.
fn antigravity_logged_in(agy: &Path) -> bool {
    static CACHE: OnceLock<Mutex<Option<(PathBuf, Instant, bool)>>> = OnceLock::new();
    let lock = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock() {
        if let Some((ref p, at, ok)) = *guard {
            if p == agy && at.elapsed() < Duration::from_secs(60) {
                return ok;
            }
        }
    }
    let ok = agy_command(agy, None)
        .args(["login", "--status"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((agy.to_path_buf(), Instant::now(), ok));
    }
    ok
}

static AGY_MODELS_CACHE: OnceLock<Mutex<Option<(PathBuf, Instant, Vec<ModelOption>)>>> =
    OnceLock::new();

/// Clears cached CLI model lists so the next request fetches fresh entries.
pub fn clear_caches() {
    if let Some(lock) = AGY_MODELS_CACHE.get() {
        if let Ok(mut g) = lock.lock() {
            *g = None;
        }
    }
}

fn antigravity_cached_ids() -> Vec<String> {
    AGY_MODELS_CACHE
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|g| {
            g.as_ref()
                .map(|(_, _, list)| list.iter().map(|m| m.id.clone()).collect())
        })
        .unwrap_or_default()
}

/// Lists models available on the user's Antigravity account via `agy models` (cached for 5 min).
fn antigravity_models(agy: &Path) -> Result<Vec<ModelOption>, String> {
    let lock = AGY_MODELS_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock() {
        if let Some((ref p, at, ref list)) = *guard {
            if p == agy && at.elapsed() < Duration::from_secs(300) {
                return Ok(list.clone());
            }
        }
    }
    let out = agy_command(agy, None)
        .arg("models")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|_| "Couldn't run Antigravity CLI".to_string())?;
    if !out.status.success() {
        return Err("Couldn't list Antigravity models. Check that you are logged in (`agy login`)".into());
    }
    let list = parse_antigravity_models(&String::from_utf8_lossy(&out.stdout));
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((agy.to_path_buf(), Instant::now(), list.clone()));
    }
    Ok(list)
}

const EFFORT_SUFFIXES: &[&str] = &["none", "low", "medium", "high", "xhigh", "max"];

/// Resolves `(model, effort, fast)` into `(--model, --effort)` CLI arguments for `agy`.
/// `agy` rejects passing `--effort` alongside an effort-suffixed `--model`, so suffixed model
/// families are always folded into `--model <base>-<effort>` with `--effort` omitted.
fn resolve_antigravity_args_with_known(
    model: &str,
    effort: &str,
    fast: bool,
    known_ids: &[String],
) -> (Option<String>, Option<String>) {
    let model = model.trim();
    let effort = effort.trim().to_ascii_lowercase();
    if model.is_empty() {
        let eff = if !effort.is_empty() {
            Some(effort)
        } else if fast {
            Some("low".into())
        } else {
            None
        };
        return (None, eff);
    }
    // Already carries an explicit effort suffix: never combine with `--effort`.
    if EFFORT_SUFFIXES
        .iter()
        .any(|s| model.ends_with(&format!("-{s}")))
    {
        return (Some(model.to_string()), None);
    }
    // Check if this base model has effort-suffixed variants in `agy models` (or built-in table).
    let mut supported: Vec<&str> = EFFORT_SUFFIXES
        .iter()
        .copied()
        .filter(|s| known_ids.iter().any(|id| id == &format!("{model}-{s}")))
        .collect();
    if supported.is_empty() {
        supported = match model {
            "gemini-4-neon" | "gemini-4-hydrogen" => vec!["low", "medium", "high", "xhigh"],
            "gemini-4-carbon" | "claude-opus-5-5" | "claude-sonnet-5-5" => {
                vec!["low", "medium", "high"]
            }
            _ => Vec::new(),
        };
    }
    if !supported.is_empty() {
        let desired = if !effort.is_empty() {
            effort.as_str()
        } else if fast {
            "low"
        } else {
            "medium"
        };
        let pick = |cand: &str| supported.iter().copied().find(|s| *s == cand);
        let chosen = pick(desired)
            .or_else(|| match desired {
                "none" => pick("low"),
                "max" => pick("xhigh").or_else(|| pick("high")),
                "xhigh" => pick("high"),
                _ => None,
            })
            .or_else(|| pick("medium"))
            .unwrap_or(supported[0]);
        return (Some(format!("{model}-{chosen}")), None);
    }
    // A model `agy` lists without a level (e.g. `gemini-pro-orchestrator`) fails with `--effort`; a
    // custom model id may take it.
    let no_levels = model.starts_with("gemini-pro-orchestrator") || known_ids.iter().any(|id| id == model);
    let eff = (!effort.is_empty() && !no_levels).then_some(effort);
    (Some(model.to_string()), eff)
}

fn resolve_antigravity_args(
    model: &str,
    effort: &str,
    fast: bool,
) -> (Option<String>, Option<String>) {
    let known = antigravity_cached_ids();
    resolve_antigravity_args_with_known(model, effort, fast, &known)
}

fn parse_antigravity_models(output: &str) -> Vec<ModelOption> {
    let mut out = Vec::new();
    for raw_line in output.lines() {
        // Ignore spinner frames prefixed by carriage returns.
        let line = raw_line.rsplit('\r').next().unwrap_or(raw_line).trim();
        if line.is_empty() || line.contains("Fetching available models") {
            continue;
        }
        let mut parts = line.splitn(2, char::is_whitespace);
        let Some(id) = parts.next().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        if !model_ok(id) || !id.contains('-') {
            continue;
        }
        let name = parts
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        out.push(ModelOption {
            id: id.to_string(),
            name,
            note: None,
            efforts: Vec::new(),
        });
    }
    out
}

#[derive(Debug, PartialEq)]
enum AgyLine {
    Delta(String),
    Result(String),
    Error(String),
    Other,
}

fn parse_antigravity_line(line: &str) -> AgyLine {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return AgyLine::Other;
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return AgyLine::Other;
    };
    match v["event"].as_str() {
        Some("step_update") => {
            let su = &v["step_update"];
            if su["step_type"] == "agent_response" {
                if let Some(delta) = su["text_delta"].as_str() {
                    if !delta.is_empty() {
                        return AgyLine::Delta(delta.to_string());
                    }
                }
            }
            AgyLine::Other
        }
        Some("result") => {
            let res = &v["result"];
            let status = res["status"].as_str().unwrap_or_default();
            if status != "SUCCESS" {
                let msg = res["error"]
                    .as_str()
                    .or_else(|| res["error"]["message"].as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Antigravity CLI failed");
                return AgyLine::Error(msg.to_string());
            }
            if let Some(resp) = res["response"].as_str() {
                if !resp.is_empty() {
                    return AgyLine::Result(resp.to_string());
                }
            }
            AgyLine::Other
        }
        _ => AgyLine::Other,
    }
}

const AGY_FAILED: &str =
    "Antigravity CLI failed. Check that you are logged in (run `agy login`) and within your usage limit";

const AGY_MAX_TURNS: usize = 6;

/// Persistent `agy --input-format stream-json --output-format stream-json` process reused across
/// up to [`AGY_MAX_TURNS`] translation batches on one worker thread.
struct AgySession {
    path: PathBuf,
    model: String,
    effort: String,
    system: String,
    dir: PathBuf,
    child: std::process::Child,
    stdin: Option<std::process::ChildStdin>,
    rx: mpsc::Receiver<AgyLine>,
    reader: Option<std::thread::JoinHandle<()>>,
    turns: usize,
    dead: bool,
}

impl Drop for AgySession {
    fn drop(&mut self) {
        self.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(h) = self.reader.take() {
            let _ = h.join();
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl AgySession {
    fn spawn(
        agy: &Path,
        model: &str,
        effort: &str,
        system: &str,
        fast: bool,
    ) -> Result<Self, String> {
        let dir = translate::private_dir()?;
        let mut cmd = agy_command(agy, Some(&dir));
        cmd.current_dir(&dir).args([
            "--disable-slash-commands",
            "--sandbox",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
        ]);
        let (resolved_model, resolved_effort) = resolve_antigravity_args(model, effort, fast);
        if let Some(m) = resolved_model {
            cmd.args(["--model", &m]);
        }
        if let Some(e) = resolved_effort {
            cmd.args(["--effort", &e]);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(_) => {
                let _ = std::fs::remove_dir_all(&dir);
                return Err("Couldn't run Antigravity CLI".to_string());
            }
        };
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().expect("piped stdout");
        let (tx, rx) = mpsc::channel::<AgyLine>();
        let reader = std::thread::spawn(move || {
            for line in std::io::BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                let parsed = parse_antigravity_line(&line);
                if parsed != AgyLine::Other && tx.send(parsed).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            path: agy.to_path_buf(),
            model: model.to_string(),
            effort: effort.to_string(),
            system: system.to_string(),
            dir,
            child,
            stdin,
            rx,
            reader: Some(reader),
            turns: 0,
            dead: false,
        })
    }

    fn matches(&self, agy: &Path, model: &str, effort: &str, system: &str) -> bool {
        !self.dead
            && self.turns < AGY_MAX_TURNS
            && self.path == agy
            && self.model == model
            && self.effort == effort
            && self.system == system
    }

    fn send_turn(&mut self, input: &str, cancel: &AtomicBool) -> Result<String, String> {
        let content = if self.turns == 0 {
            codex_prompt(&self.system, input)
        } else {
            format!(
                "Translate this next batch following the exact same rules and JSON format. Reply with ONLY the JSON object:\n\n{input}"
            )
        };
        let mut payload = serde_json::json!({
            "event": "user",
            "message": { "content": content }
        })
        .to_string();
        payload.push('\n');
        let Some(stdin) = self.stdin.as_mut() else {
            self.dead = true;
            return Err(AGY_FAILED.into());
        };
        if stdin.write_all(payload.as_bytes()).is_err() || stdin.flush().is_err() {
            self.dead = true;
            return Err(AGY_FAILED.into());
        }
        let started = Instant::now();
        let mut text = String::new();
        loop {
            if cancel.load(Ordering::Relaxed) || started.elapsed() > translate::TIMEOUT {
                self.dead = true;
                return Err(if cancel.load(Ordering::Relaxed) {
                    "Canceled".into()
                } else {
                    "Antigravity CLI timed out".into()
                });
            }
            match self.rx.recv_timeout(Duration::from_millis(50)) {
                Ok(AgyLine::Delta(d)) => {
                    if text.len() < translate::MAX_OUTPUT {
                        text.push_str(&d);
                    }
                }
                Ok(AgyLine::Result(r)) => {
                    self.turns += 1;
                    let out = if !r.trim().is_empty() { r } else { text };
                    return if out.trim().is_empty() {
                        self.dead = true;
                        Err(AGY_FAILED.into())
                    } else {
                        Ok(out)
                    };
                }
                Ok(AgyLine::Error(m)) => {
                    self.dead = true;
                    return Err(format!(
                        "Antigravity CLI failed: {}",
                        m.chars().take(200).collect::<String>()
                    ));
                }
                Ok(AgyLine::Other) | Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    self.dead = true;
                    return if !text.trim().is_empty() {
                        Ok(text)
                    } else {
                        Err(AGY_FAILED.into())
                    };
                }
            }
        }
    }
}

fn run_antigravity_pooled(
    slot: &mut Option<AgySession>,
    agy: &Path,
    model: &str,
    effort: &str,
    system: &str,
    input: &str,
    fast: bool,
    cancel: &AtomicBool,
) -> Result<String, String> {
    let reuse = slot
        .as_ref()
        .is_some_and(|s| s.matches(agy, model, effort, system));
    if !reuse {
        *slot = Some(AgySession::spawn(agy, model, effort, system, fast)?);
    }
    let res = slot.as_mut().unwrap().send_turn(input, cancel);
    if res.is_err() || slot.as_ref().is_some_and(|s| s.dead || s.turns >= AGY_MAX_TURNS) {
        *slot = None;
    }
    res
}

/// Runs headless `agy --disable-slash-commands --sandbox --input-format stream-json --output-format stream-json`
/// in an empty private folder. The prompt goes over stdin as a single NDJSON `user` event so paper
/// text never touches argv.
fn run_antigravity(
    agy: &Path,
    model: &str,
    effort: &str,
    system: &str,
    input: &str,
    images: &[ImageInput],
    fast: bool,
    cancel: &AtomicBool,
    mut on_delta: impl FnMut(&str),
) -> Result<String, String> {
    let dir = translate::private_dir()?;
    // Its stream input takes text only, but the agent can open image files in its own working
    // folder: save the figures there and point it at them.
    let image_names: Vec<String> = write_image_files(&dir, images)?
        .iter()
        .filter_map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
        .collect();
    let mut cmd = agy_command(agy, Some(&dir));
    cmd.current_dir(&dir).args([
        "--disable-slash-commands",
        "--sandbox",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
    ]);
    let (resolved_model, resolved_effort) = resolve_antigravity_args(model, effort, fast);
    if let Some(m) = resolved_model {
        cmd.args(["--model", &m]);
    }
    if let Some(e) = resolved_effort {
        cmd.args(["--effort", &e]);
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let result = (|| {
        let mut child = cmd
            .spawn()
            .map_err(|_| "Couldn't run Antigravity CLI".to_string())?;
        let mut stdin = child.stdin.take().expect("piped stdin");
        let mut content = codex_prompt(system, input);
        if !image_names.is_empty() {
            content.push_str(&format!(
                "\n\nThe figure the question is about is saved in the current directory as {}. \
                 Open it with your file viewer and look at it before answering.",
                image_names.join(", ")
            ));
        }
        let mut payload = serde_json::json!({
            "event": "user",
            "message": { "content": content }
        })
        .to_string();
        payload.push('\n');
        let writer = std::thread::spawn(move || {
            let _ = stdin.write_all(payload.as_bytes());
        });
        let stdout = child.stdout.take().expect("piped stdout");
        let (tx, rx) = mpsc::channel::<AgyLine>();
        let reader = std::thread::spawn(move || {
            let mut read = 0usize;
            for line in std::io::BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                read += line.len();
                if read > translate::MAX_OUTPUT {
                    break;
                }
                let parsed = parse_antigravity_line(&line);
                if parsed != AgyLine::Other && tx.send(parsed).is_err() {
                    break;
                }
            }
        });
        let started = Instant::now();
        let mut text = String::new();
        let mut final_result: Option<String> = None;
        let mut failed: Option<String> = None;
        loop {
            if cancel.load(Ordering::Relaxed) || started.elapsed() > translate::TIMEOUT {
                let _ = child.kill();
                let _ = child.wait();
                let _ = writer.join();
                let _ = reader.join();
                return Err(if cancel.load(Ordering::Relaxed) {
                    "Canceled".into()
                } else {
                    "Antigravity CLI timed out".into()
                });
            }
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(AgyLine::Delta(d)) => {
                    text.push_str(&d);
                    on_delta(&d);
                }
                Ok(AgyLine::Result(r)) => {
                    final_result = Some(r);
                }
                Ok(AgyLine::Error(m)) => failed = Some(m),
                Ok(AgyLine::Other) | Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        let status = child
            .wait()
            .map_err(|_| "Couldn't check on Antigravity CLI".to_string())?;
        let _ = writer.join();
        let _ = reader.join();
        if let Some(m) = failed {
            return Err(format!(
                "Antigravity CLI failed: {}",
                m.chars().take(200).collect::<String>()
            ));
        }
        if !text.trim().is_empty() && status.success() {
            return Ok(text);
        }
        match final_result.filter(|r| !r.trim().is_empty()) {
            Some(r) if status.success() => {
                on_delta(&r);
                Ok(r)
            }
            _ => Err(AGY_FAILED.into()),
        }
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

#[cfg(test)]
mod tests {

    #[test]
    fn reads_raster_data_urls_and_skips_the_rest() {
        let png = ImageInput::from_data_url("data:image/png;base64,iVBORw0KGgo=").unwrap();
        assert_eq!(png.media_type, "image/png");
        assert_eq!(png.data, "iVBORw0KGgo=");
        assert_eq!(png.data_url(), "data:image/png;base64,iVBORw0KGgo=");
        assert_eq!(ImageInput::from_data_url("data:IMAGE/JPEG;base64,/9j/").unwrap().media_type, "image/jpeg");
        // SVG, non-base64, web URLs and empty data are not sent to the model.
        assert!(ImageInput::from_data_url("data:image/svg+xml;base64,PHN2Zz4=").is_none());
        assert!(ImageInput::from_data_url("data:image/png,rawbytes").is_none());
        assert!(ImageInput::from_data_url("https://arxiv.org/html/x1.png").is_none());
        assert!(ImageInput::from_data_url("data:image/png;base64,").is_none());
    }

    #[test]
    fn writes_figures_as_files_for_the_clis() {
        let dir = translate::private_dir().unwrap();
        let imgs = [
            ImageInput { media_type: "image/jpeg".into(), data: "/9j/4A==".into() },
            ImageInput { media_type: "image/png".into(), data: "iVBORw0KGgo=".into() },
        ];
        let files = write_image_files(&dir, &imgs).unwrap();
        let names: Vec<_> = files.iter().map(|f| f.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["figure-1.jpg", "figure-2.png"]);
        assert_eq!(std::fs::read(&files[1]).unwrap(), b"\x89PNG\r\n\x1a\n");
        let bad = [ImageInput { media_type: "image/png".into(), data: "not base64!".into() }];
        assert!(write_image_files(&dir, &bad).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
    #[test]
    fn codex_cache_lists_only_visible_models() {
        let body = r#"{"models":[
            {"slug":"gpt-a","display_name":"GPT-A","visibility":"list","description":"Workhorse.",
             "supported_reasoning_levels":[{"effort":"low"},{"effort":"high"},{"effort":"max"},{"effort":"ultra"}]},
            {"slug":"gpt-hidden","display_name":"Hidden","visibility":"hide"},
            {"slug":"bad name;rm","visibility":"list"},
            {"slug":"gpt-b","visibility":"list"}
        ]}"#;
        let list = super::codex_model_list(body);
        let ids: Vec<&str> = list.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["gpt-a", "gpt-b"]);
        assert_eq!(list[0].name.as_deref(), Some("GPT-A"));
        assert_eq!(list[0].note.as_deref(), Some("Workhorse."));
        assert_eq!(list[1].name, None);
        assert_eq!(list[0].efforts, ["low", "high", "max"]);
        assert!(list[1].efforts.is_empty());
        let fit = |e: &str| super::codex_effort(e, &list[0].efforts);
        assert_eq!((fit("max"), fit("xhigh"), fit("none"), fit("")), ("max".into(), "high".into(), "low".into(), String::new()));
        assert_eq!(super::codex_effort("max", &[]), "xhigh");
        assert!(super::codex_model_list("not json").is_empty());
    }

    use super::*;

    #[test]
    fn settings_pick_slots_and_default_models() {
        let mut s = Settings::default();
        assert_eq!(s.provider, Provider::ClaudeCode);
        assert_eq!(
            (s.slot(), s.model()),
            ("claude-code".to_string(), "sonnet".to_string())
        );
        s.provider = Provider::Anthropic;
        assert_eq!(s.model(), ANTHROPIC_MODEL);
        s.provider = Provider::Openai;
        s.preset = "openrouter".into();
        assert_eq!(s.slot(), "openai:openrouter");
        assert_eq!(s.model(), "");
        s.models.insert(
            "openai:openrouter".into(),
            " anthropic/claude-sonnet ".into(),
        );
        assert_eq!(s.model(), "anthropic/claude-sonnet");
        assert_eq!(s.openai_base(), "https://openrouter.ai/api/v1");
        s.preset = "custom".into();
        s.base_url = "https://llm.example.com/v1/".into();
        assert_eq!(s.openai_base(), "https://llm.example.com/v1");
        s.preset = "ollama".into();
        assert!(!s.needs_key());
        s.preset = "custom".into();
        assert!(!s.needs_key());
        s.preset = "no-such-preset".into();
        assert_eq!(s.openai_base(), "https://api.openai.com/v1");
    }

    #[test]
    fn a_role_uses_its_own_model_and_the_rest_the_default() {
        let mut s: Settings = serde_json::from_str(r#"{"provider":"antigravity","models":{"antigravity":"gemini-4-neon","claude-code":"opus"},"efforts":{"antigravity":"xhigh","claude-code":"max"}}"#).unwrap();
        assert_eq!(s.for_role("translate"), s);
        s.roles.insert("translate".into(), Choice { slot: "claude-code".into(), model: "haiku".into(), effort: "low".into() });
        s.roles.insert("code".into(), Choice { slot: "claude-code".into(), ..Choice::default() });
        s.roles.insert("guide".into(), Choice { slot: "gone".into(), ..Choice::default() });
        let of = |r: &str| { let x = s.for_role(r); (x.slot(), x.model(), x.effort()) };
        assert_eq!(of("translate"), ("claude-code".into(), "haiku".into(), "low".into()));
        // Nothing picked means the backend's default, not what the main choice has for it.
        assert_eq!(of("code"), ("claude-code".into(), "sonnet".into(), String::new()));
        for r in ["ask", "guide", ""] {
            assert_eq!(of(r), ("antigravity".into(), "gemini-4-neon".into(), "xhigh".into()));
        }
    }

    #[test]
    fn old_or_partial_settings_files_still_load() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(
            s,
            Settings {
                preset: "openai".into(),
                ..Settings::default()
            }
        );
        let s: Settings = serde_json::from_str(r#"{"provider":"codex"}"#).unwrap();
        assert_eq!(s.provider, Provider::Codex);
    }

    #[test]
    fn keys_only_travel_over_https_or_to_this_computer() {
        assert!(base_allowed("https://api.openai.com/v1", true));
        assert!(base_allowed("http://localhost:11434/v1", true));
        assert!(base_allowed("http://127.0.0.1:8000/v1", true));
        assert!(!base_allowed("http://api.example.com/v1", true));
        assert!(!base_allowed("http://localhost.evil.example/v1", true));
        assert!(!base_allowed("http://localhost@evil.example/v1", true));
        // A LAN server without a key is fine; with a key it must be https.
        assert!(base_allowed("http://192.168.0.9:11434/v1", false));
        assert!(!base_allowed("http://192.168.0.9:11434/v1", true));
        assert!(!base_allowed("ftp://example.com", false));
        assert!(!base_allowed("", false));
    }

    #[test]
    fn model_names_stay_plain() {
        for ok in [
            "sonnet",
            "gpt-5.5",
            "anthropic/claude-sonnet-5.5",
            "llama3:8b",
            "",
        ] {
            assert!(model_ok(ok), "{ok}");
        }
        assert!(!model_ok("--dangerously-bypass-approvals-and-sandbox"));
        assert!(!model_ok("x\" & calc"));
    }

    #[test]
    fn codex_tools_are_all_turned_off_or_codex_is_refused() {
        let have: Features = ["shell_tool", "apps", "fast_mode"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(
            codex_lockdown(&have).unwrap(),
            vec!["--disable", "shell_tool", "--disable", "apps"]
        );
        let old: Features = ["apps".to_string()].into_iter().collect();
        assert_eq!(codex_lockdown(&old), None);
    }

    #[test]
    fn debug_never_prints_a_key() {
        let b = Backend::Anthropic {
            base: ANTHROPIC_BASE.into(),
            key: "sk-ant-secret".into(),
            model: "m".into(),
            effort: String::new(),
        };
        assert!(!format!("{b:?}").contains("secret"));
    }

    #[test]
    fn reads_anthropic_and_openai_streams() {
        assert_eq!(
            parse_anthropic(
                r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}"#
            ),
            Event::Text("Hi".into())
        );
        assert_eq!(
            parse_anthropic(
                r#"{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"x"}}"#
            ),
            Event::Other
        );
        assert_eq!(parse_anthropic(r#"{"type":"message_stop"}"#), Event::Done);
        assert_eq!(
            parse_anthropic(
                r#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#
            ),
            Event::Error("Overloaded".into())
        );
        assert_eq!(
            parse_openai(r#"{"choices":[{"delta":{"content":"Hi"}}]}"#),
            Event::Text("Hi".into())
        );
        assert_eq!(
            parse_openai(r#"{"choices":[{"delta":{"role":"assistant"}}]}"#),
            Event::Other
        );
        assert_eq!(parse_openai(" [DONE]"), Event::Done);
        assert_eq!(
            parse_openai(r#"{"error":{"message":"bad"}}"#),
            Event::Error("bad".into())
        );
        assert_eq!(
            parse_openai(r#"{"choices":[{"delta":{},"finish_reason":"length"}]}"#),
            Event::Error(CUT_OFF.into())
        );
        assert_eq!(
            parse_anthropic(r#"{"type":"message_delta","delta":{"stop_reason":"max_tokens"}}"#),
            Event::Error(CUT_OFF.into())
        );
        assert_eq!(
            parse_anthropic(r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"}}"#),
            Event::Other
        );
    }

    #[test]
    fn reads_codex_events() {
        assert_eq!(
            parse_codex_line(
                r#"{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"{\"units\":[]}"}}"#
            ),
            CodexLine::Message(r#"{"units":[]}"#.into())
        );
        assert_eq!(
            parse_codex_line(r#"{"type":"item.completed","item":{"type":"reasoning","text":"x"}}"#),
            CodexLine::Other
        );
        assert_eq!(
            parse_codex_line(r#"{"type":"turn.failed","error":{"message":"usage limit"}}"#),
            CodexLine::Failed("usage limit".into())
        );
        assert_eq!(
            parse_codex_line(r#"{"type":"error","message":"Reconnecting... 1/5"}"#),
            CodexLine::Other
        );
        assert!(codex_prompt("SYS", "IN").starts_with("<instructions>\nSYS\n</instructions>"));
    }

    #[test]
    fn api_errors_are_short_and_plain() {
        assert!(
            http_error(401, r#"{"error":{"message":"invalid x-api-key"}}"#)
                .starts_with("The API key was rejected")
        );
        assert!(http_error(429, "").starts_with("The API rate limit"));
        assert_eq!(http_error(500, "oops"), "The API request failed (HTTP 500)");
        let long = format!(r#"{{"error":{{"message":"{}"}}}}"#, "x".repeat(500));
        assert!(http_error(400, &long).len() < 260);
    }

    #[test]
    fn lists_models_from_either_shape() {
        assert_eq!(
            model_ids(r#"{"data":[{"id":"b"},{"id":"a"}]}"#),
            vec!["b", "a"]
        );
        assert_eq!(
            model_ids(r#"{"models":[{"name":"models/gemini-x"}]}"#),
            vec!["gemini-x"]
        );
        assert!(model_ids("nope").is_empty());
    }

    #[test]
    fn model_list_skips_models_a_gateway_cannot_chat_with() {
        let body = r#"{"data":[
            {"id":"chat","endpoints":["chat_completions","responses"],"status":"active"},
            {"id":"responses-only","endpoints":["responses"],"status":"active"},
            {"id":"image","endpoints":["images_generations"],"status":"active"},
            {"id":"retired","endpoints":["chat_completions"],"status":"retired"},
            {"id":"plain"}
        ]}"#;
        assert_eq!(model_ids(body), vec!["chat", "plain"]);
    }

    fn fake(model: &str) -> Backend {
        Backend::Openai {
            base: "http://localhost:1/v1".into(),
            key: None,
            model: model.into(),
            effort: String::new(),
        }
    }

    fn model_of(b: &Backend) -> String {
        match b {
            Backend::Openai { model, .. } => model.clone(),
            _ => String::new(),
        }
    }

    /// Runs a chain of fake backends; `answer(model)` says what each one does.
    fn run(
        links: &[(String, Backend)],
        switch: &Mutex<Switch>,
        tried: &mut Vec<String>,
        answer: impl Fn(&str, &mut dyn FnMut(&str)) -> Result<String, String>,
    ) -> Result<String, String> {
        run_chain(
            "claude-code",
            &None,
            links,
            switch,
            &AtomicBool::new(false),
            &mut |b, f| {
                tried.push(model_of(b));
                answer(&model_of(b), f)
            },
            &mut |_| {},
        )
    }

    #[test]
    fn a_usage_limit_hands_over_to_the_next_backup_and_rests() {
        let links = vec![
            ("claude-code".to_string(), fake("a")),
            ("openai:opengateway".to_string(), fake("b")),
        ];
        let switch = Mutex::new(Switch::default());
        let limited = |m: &str, _: &mut dyn FnMut(&str)| match m {
            "a" => Err("Claude Code is at its usage limit: resets 5pm".to_string()),
            m => Ok(format!("from {m}")),
        };
        let mut tried = Vec::new();
        assert_eq!(run(&links, &switch, &mut tried, limited).unwrap(), "from b");
        assert_eq!(tried, ["a", "b"]);
        let serving = switch.lock().unwrap().serving.values().next().cloned().unwrap();
        assert_eq!(serving.0, "openai:opengateway");
        assert!(serving.1.contains("usage limit"));
        // While it rests, the chosen backend isn't tried at all.
        let mut tried = Vec::new();
        run(&links, &switch, &mut tried, limited).unwrap();
        assert_eq!(tried, ["b"]);
        // Once the rest is over and it answers, it is back in use.
        switch.lock().unwrap().resting.clear();
        let mut tried = Vec::new();
        let ok = |m: &str, _: &mut dyn FnMut(&str)| Ok::<_, String>(format!("from {m}"));
        assert_eq!(run(&links, &switch, &mut tried, ok).unwrap(), "from a");
        assert!(switch.lock().unwrap().serving.is_empty());
    }

    #[test]
    fn other_failures_and_half_sent_replies_stay_with_the_backend() {
        let links = vec![
            ("claude-code".to_string(), fake("a")),
            ("codex".to_string(), fake("b")),
        ];
        let switch = Mutex::new(Switch::default());
        let mut tried = Vec::new();
        let bad =
            |_: &str, _: &mut dyn FnMut(&str)| Err::<String, _>("Couldn't read the reply".into());
        assert!(run(&links, &switch, &mut tried, bad).is_err());
        assert_eq!(tried, ["a"]);
        let mut tried = Vec::new();
        let half = |_: &str, f: &mut dyn FnMut(&str)| {
            f("part");
            Err::<String, _>("The API rate limit was reached".into())
        };
        assert!(run(&links, &switch, &mut tried, half).is_err());
        assert_eq!(tried, ["a"]);
    }

    #[test]
    fn the_last_backup_is_tried_even_while_resting() {
        let links = vec![
            ("claude-code".to_string(), fake("a")),
            ("codex".to_string(), fake("b")),
        ];
        let switch = Mutex::new(Switch::default());
        let far = Instant::now() + REST;
        for slot in ["claude-code", "codex"] {
            switch
                .lock()
                .unwrap()
                .resting
                .insert(slot.into(), (far, "limit".into()));
        }
        let mut tried = Vec::new();
        let err = run(&links, &switch, &mut tried, |_, _| {
            Err("Codex failed: usage limit".to_string())
        });
        assert_eq!(tried, ["b"]);
        assert!(err.unwrap_err().contains("Codex"));
    }

    #[test]
    fn switchable_errors() {
        for e in [
            "Claude Code is at its usage limit",
            "Claude Code failed. Check that you are logged in and within your usage limit",
            "The API rate limit was reached. Wait a moment and try again",
            "The API account is out of credit",
            "The API key was rejected. Check it in Model settings",
            NO_KEY,
            CODEX_MISSING,
            translate::NOT_INSTALLED,
        ] {
            assert!(switchable(e), "{e}");
        }
        for e in [
            "Couldn't reach the API. Check your connection",
            "Canceled",
            "Couldn't read the reply from Claude Code",
            "the reply was cut off at the model's length limit",
        ] {
            assert!(!switchable(e), "{e}");
        }
    }

    #[test]
    fn backups_build_a_chain_even_when_the_chosen_one_cannot_run() {
        let dir = std::env::temp_dir().join(format!("openpaper-chain-test-{}", std::process::id()));
        let store = Store::new(&dir);
        let mut s = Settings {
            provider: Provider::Anthropic,
            ..Settings::default()
        };
        s.models.insert("openai:ollama".into(), "llama".into());
        assert_eq!(backend(&s, &store).unwrap_err(), NO_KEY);
        s.backups = vec!["anthropic".into(), "openai:ollama".into(), "nope".into()];
        match backend(&s, &store).unwrap() {
            Backend::Chain { unready, links, .. } => {
                assert_eq!(unready.as_deref(), Some(NO_KEY));
                assert_eq!(links.len(), 1);
                assert_eq!(links[0].0, "openai:ollama");
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(s.with_slot("openai:nope"), None);
        assert_eq!(s.with_slot("codex").unwrap().slot(), "codex");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn opengateway_works_with_a_key_and_no_pick() {
        let s = Settings {
            provider: Provider::Openai,
            preset: "opengateway".into(),
            ..Settings::default()
        };
        assert_eq!(s.slot(), "openai:opengateway");
        assert_eq!(s.openai_base(), "https://apis.opengateway.ai/v1");
        assert_eq!(s.model(), "anthropic/claude-sonnet-5-5");
        assert!(s.needs_key());
        assert_eq!(s.key_page(), Some("https://opengateway.ai/api-keys"));
        assert_eq!(label(&s), "OpenGateway");
        let ollama = Settings {
            preset: "ollama".into(),
            ..s.clone()
        };
        assert_eq!(ollama.key_page(), None);
        assert_eq!(Settings::default().key_page(), None);
    }

    #[test]
    fn keys_are_saved_apart_and_hinted() {
        let dir = std::env::temp_dir().join(format!("openpaper-llm-test-{}", std::process::id()));
        let store = Store::new(&dir);
        assert_eq!(store.key("anthropic"), None);
        store.set_key("anthropic", Some(" sk-ant-123456 ")).unwrap();
        assert_eq!(store.key("anthropic").as_deref(), Some("sk-ant-123456"));
        assert_eq!(
            store.key_hints().get("anthropic").map(String::as_str),
            Some("3456")
        );
        assert!(store.set_key("anthropic", Some("sk-ant 123")).is_err());
        store.set_key("short", Some("abcd")).unwrap();
        assert_eq!(store.key_hints().get("short").map(String::as_str), Some(""));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join("keys.json"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o077, 0);
        }
        store.set_key("anthropic", None).unwrap();
        assert_eq!(store.key("anthropic"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_native_gemini_stream_and_skips_thought_parts() {
        assert_eq!(
            parse_gemini(
                r#"{"candidates":[{"content":{"parts":[{"text":"thinking...","thought":true},{"text":"Hello"}]}}]}"#
            ),
            Event::Text("Hello".into())
        );
        assert_eq!(
            parse_gemini(
                r#"{"candidates":[{"content":{"parts":[{"text":"only thought","thought":true}]}}]}"#
            ),
            Event::Other
        );
        assert_eq!(
            parse_gemini(r#"{"candidates":[{"finishReason":"MAX_TOKENS"}]}"#),
            Event::Error(CUT_OFF.into())
        );
        assert_eq!(
            parse_gemini(r#"{"error":{"message":"API key not valid"}}"#),
            Event::Error("API key not valid".into())
        );
    }

    #[test]
    fn parses_gemini_model_list_and_antigravity_cli_events() {
        let body = r#"{"models":[
            {"name":"models/gemini-2.5-flash","displayName":"Gemini 2.5 Flash","description":"Fast model","supportedGenerationMethods":["generateContent"]},
            {"name":"models/text-embedding-004","displayName":"Embedding","supportedGenerationMethods":["embedContent"]},
            {"name":"models/imagen-3.0","displayName":"Imagen","supportedGenerationMethods":["generateContent"]}
        ]}"#;
        let list = gemini_model_list(body);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "gemini-2.5-flash");
        assert_eq!(list[0].name.as_deref(), Some("Gemini 2.5 Flash"));
        assert_eq!(
            parse_antigravity_line(
                r#"{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"Hi"}}"#
            ),
            AgyLine::Delta("Hi".into())
        );
        assert_eq!(
            parse_antigravity_line(
                r#"{"event":"result","result":{"status":"SUCCESS","response":"OK"}}"#
            ),
            AgyLine::Result("OK".into())
        );
        assert_eq!(
            parse_antigravity_line(
                r#"{"event":"result","result":{"status":"ERROR","error":"quota exceeded"}}"#
            ),
            AgyLine::Error("quota exceeded".into())
        );
        let parsed_models = parse_antigravity_models(
            "\r⠋ Fetching available models...\rgemini-4-neon-high    Gemini 4 Neon (High)\ngemini-4-hydrogen-low  Gemini 4 Hydrogen (Low)\n",
        );
        assert_eq!(parsed_models.len(), 2);
        assert_eq!(parsed_models[0].id, "gemini-4-neon-high");
        assert_eq!(parsed_models[0].name.as_deref(), Some("Gemini 4 Neon (High)"));

        let mut s = Settings {
            provider: Provider::Gemini,
            ..Settings::default()
        };
        assert_eq!(s.slot(), "gemini");
        assert_eq!(s.model(), GEMINI_MODEL);
        assert!(s.needs_key());
        assert_eq!(s.key_page(), Some(GEMINI_KEYS));
        s.provider = Provider::Antigravity;
        assert_eq!(s.slot(), "antigravity");
        assert_eq!(s.model(), "");
        assert!(!s.needs_key());
        assert_eq!(s.with_slot("gemini").unwrap().provider, Provider::Gemini);
        assert_eq!(s.with_slot("antigravity").unwrap().provider, Provider::Antigravity);
        // Legacy "gemini-cli" settings deserialize seamlessly to Antigravity.
        let migrated: Settings = serde_json::from_str(r#"{"provider":"gemini-cli"}"#).unwrap();
        assert_eq!(migrated.provider, Provider::Antigravity);
    }

    #[test]
    fn resolves_antigravity_model_and_effort_without_flag_conflicts() {
        let known: Vec<String> = [
            "gemini-4-hydrogen-low",
            "gemini-4-hydrogen-medium",
            "gemini-4-hydrogen-high",
            "gemini-4-hydrogen-xhigh",
            "claude-sonnet-5-5-low",
            "claude-sonnet-5-5-medium",
            "claude-sonnet-5-5-high",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        // Default model + fast -> --effort low
        assert_eq!(
            resolve_antigravity_args_with_known("", "", true, &known),
            (None, Some("low".into()))
        );
        // Default model + explicit effort -> --effort high
        assert_eq!(
            resolve_antigravity_args_with_known("", "high", true, &known),
            (None, Some("high".into()))
        );
        // Base model + explicit effort -> folded into --model <base>-<effort>, no --effort flag
        assert_eq!(
            resolve_antigravity_args_with_known("gemini-4-hydrogen", "xhigh", false, &known),
            (Some("gemini-4-hydrogen-xhigh".into()), None)
        );
        // Base model + default effort on fast batch -> folded to -low
        assert_eq!(
            resolve_antigravity_args_with_known("gemini-4-hydrogen", "", true, &known),
            (Some("gemini-4-hydrogen-low".into()), None)
        );
        // Clamps unsupported xhigh -> high for claude-sonnet-5-5
        assert_eq!(
            resolve_antigravity_args_with_known("claude-sonnet-5-5", "xhigh", false, &known),
            (Some("claude-sonnet-5-5-high".into()), None)
        );
        // Already suffixed legacy saved model never adds --effort
        assert_eq!(
            resolve_antigravity_args_with_known("gemini-4-neon-high", "low", false, &known),
            (Some("gemini-4-neon-high".into()), None)
        );
        // Standalone model passes --effort through when set
        assert_eq!(
            resolve_antigravity_args_with_known("gemini-pro-orchestrator", "high", false, &known),
            (Some("gemini-pro-orchestrator".into()), None)
        );
    }

    #[test]
    fn anthropic_effort_in_the_form_each_model_takes() {
        let set = |model: &str, effort: &str| {
            let mut b = serde_json::json!({ "max_tokens": ANTHROPIC_MAX_TOKENS });
            set_anthropic_effort(&mut b, model, effort);
            b
        };
        for m in ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "claude-sonnet-5"] {
            let b = set(m, "high");
            assert_eq!(b["output_config"]["effort"], "high", "{m}");
            assert!(b.get("thinking").is_none(), "{m}");
        }
        assert_eq!(set("claude-sonnet-5-6", "none")["output_config"]["effort"], "low");
        assert_eq!(set("claude-sonnet-4-6", "xhigh")["output_config"]["effort"], "high");
        assert!(set("claude-opus-5-6", "").get("output_config").is_none());
        assert_eq!(set("claude-opus-5-6", "max")["max_tokens"], 64_000);
        let old = set("claude-sonnet-4-5-20250929", "medium");
        assert_eq!(old["thinking"]["budget_tokens"], 4096);
        assert!(old.get("output_config").is_none());
        assert_eq!(set("claude-haiku-4-5-20251001", "high")["max_tokens"], ANTHROPIC_MAX_TOKENS);
        assert!(set("claude-3-5-sonnet-20241022", "").get("thinking").is_none());
    }

}
