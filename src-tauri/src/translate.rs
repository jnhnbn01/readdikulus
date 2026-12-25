//! Sentence-aligned translation through the user's logged-in Claude Code CLI.
//!
//! Claude runs with every tool, MCP server, slash command, setting source and session file
//! disabled, in an empty private working directory. Paper text goes in on stdin only.

use crate::lang::Lang;
use crate::model::Unit;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub const MODEL: &str = "sonnet";
/// Bumped whenever the Korean SYSTEM_PROMPT changes the writing style, so older Korean
/// translations can be redone. 1: plain declarative style, 2: polite formal style with natural
/// Korean word order, 3: terms of the field stay in English. Other languages have a single style.
pub const STYLE: u32 = 3;
const FIRST_BATCH_SENTENCES: usize = 12;
const FIRST_BATCH_CHARS: usize = 2000;
const BATCH_SENTENCES: usize = 40;
const BATCH_CHARS: usize = 7000;
pub(crate) const TIMEOUT: Duration = Duration::from_secs(300);
pub(crate) const MAX_OUTPUT: usize = 4 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GlossaryEntry {
    pub term: String,
    pub translation: String,
}

/// Which text to write: a faithful translation or an easy explanation of each sentence.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Plain,
    Easy,
}

impl Mode {
    /// The system prompt for this mode and target language, loaded from the per-language prompt
    /// Markdown (`prompts/<lang>/translation.md` or `translation_easy.md`).
    pub fn prompt(self, lang: Lang) -> Cow<'static, str> {
        let pid = match self {
            Mode::Plain => crate::prompts::PromptId::Translation,
            Mode::Easy => crate::prompts::PromptId::TranslationEasy,
        };
        let raw = crate::prompts::effective(pid, lang);
        Cow::Owned(crate::prompts::with_json_guard(
            raw,
            "\"units\"",
            r#"Input on stdin is JSON: {"paper": title, "units": [{"id": n, "sentences": [english, ...]}]}.
Reply with ONLY this JSON and nothing else: {"units": [{"id": n, "sentences": [translation, ...]}]}
Copy every math placeholder like ⟦M12⟧ exactly and keep the same unit ids and sentence counts."#,
        ))
    }
}

/// Fills `{LANG}`, `{REGISTER}`, `{FIGURE}` and `{TABLE}` in a prompt template.
pub(crate) fn fill(template: &str, lang: Lang) -> String {
    let (figure, table) = lang.caption_words();
    template
        .replace("{LANG}", lang.name())
        .replace("{REGISTER}", lang.register())
        .replace("{FIGURE}", figure)
        .replace("{TABLE}", table)
}

#[derive(Serialize)]
struct Request<'a> {
    paper: &'a str,
    units: Vec<RequestUnit<'a>>,
}

#[derive(Serialize)]
struct RequestUnit<'a> {
    id: u32,
    sentences: &'a [String],
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    heading: bool,
}

#[derive(Deserialize)]
struct Reply {
    units: Vec<Unit>,
}

#[derive(Deserialize)]
struct CliEnvelope {
    #[serde(default)]
    is_error: bool,
    #[serde(default)]
    result: String,
}

pub fn find_claude() -> Option<PathBuf> {
    claude_candidates().into_iter().find(|p| is_program(p))
}

fn claude_candidates() -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(h) = std::env::var_os("HOME").map(PathBuf::from) {
        candidates.push(h.join(".local/bin/claude"));
        candidates.push(h.join(".claude/local/claude"));
        candidates.push(h.join(".npm-global/bin/claude"));
    }
    candidates.push("/opt/homebrew/bin/claude".into());
    candidates.push("/usr/local/bin/claude".into());
    if let Some(path) = std::env::var_os("PATH") {
        candidates.extend(std::env::split_paths(&path).map(|d| d.join("claude")));
    }
    candidates
}

pub(crate) fn is_program(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

/// Clears the environment of `cmd` and passes back only what the CLI needs to find its login,
/// so no API key or other setting from the app's environment reaches it. `tmp` becomes its temp dir.
pub(crate) fn scrub_env(cmd: &mut Command, claude: &Path, tmp: Option<&Path>) {
    cmd.env_clear()
        .env("PATH", child_path(claude))
        .env("LANG", "en_US.UTF-8");
    for key in PASS_ENV {
        if let Some(v) = std::env::var_os(key) {
            cmd.env(key, v);
        }
    }
    if let Some(dir) = tmp {
        for key in TMP_ENV {
            cmd.env(key, dir);
        }
    }
}

const PASS_ENV: &[&str] = &["HOME", "USER", "LOGNAME"];
const TMP_ENV: &[&str] = &["TMPDIR"];

/// Login state of the Claude Code CLI, checked with `claude auth status` (no model call).
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeStatus {
    pub installed: bool,
    pub logged_in: bool,
    pub path: Option<String>,
}

pub fn claude_status() -> ClaudeStatus {
    let Some(claude) = find_claude() else {
        return ClaudeStatus {
            installed: false,
            logged_in: false,
            path: None,
        };
    };
    let mut cmd = Command::new(&claude);
    scrub_env(&mut cmd, &claude, None);
    let logged_in = cmd
        .args(["auth", "status"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .and_then(|o| serde_json::from_slice::<serde_json::Value>(&o.stdout).ok())
        .and_then(|v| v.get("loggedIn").and_then(|b| b.as_bool()))
        .unwrap_or(false);
    ClaudeStatus {
        installed: true,
        logged_in,
        path: Some(claude.display().to_string()),
    }
}

/// Groups consecutive units into batches small enough for one reliable reply.
/// The very first batch is kept smaller so the title and abstract appear quickly.
pub fn batches(units: &[Unit]) -> Vec<Vec<Unit>> {
    let mut out: Vec<Vec<Unit>> = Vec::new();
    let mut current: Vec<Unit> = Vec::new();
    let (mut sentences, mut chars) = (0, 0);
    for u in units {
        let len: usize = u.sentences.iter().map(|s| s.len()).sum();
        let (max_sentences, max_chars) = if out.is_empty() {
            (FIRST_BATCH_SENTENCES, FIRST_BATCH_CHARS)
        } else {
            (BATCH_SENTENCES, BATCH_CHARS)
        };
        if !current.is_empty()
            && (sentences + u.sentences.len() > max_sentences || chars + len > max_chars)
        {
            out.push(std::mem::take(&mut current));
            sentences = 0;
            chars = 0;
        }
        sentences += u.sentences.len();
        chars += len;
        current.push(u.clone());
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

fn placeholders(s: &str) -> Vec<&str> {
    let mut out: Vec<&str> = s
        .match_indices('⟦')
        .filter_map(|(i, _)| s[i..].find('⟧').map(|j| &s[i..i + j + '⟧'.len_utf8()]))
        .collect();
    out.sort_unstable();
    out
}

/// A translated unit is usable when it keeps the sentence count and every math placeholder.
fn valid(src: &Unit, ko: &Unit) -> bool {
    src.sentences.len() == ko.sentences.len()
        && src
            .sentences
            .iter()
            .zip(&ko.sentences)
            .all(|(en, k)| placeholders(en) == placeholders(k) && !k.trim().is_empty())
}

pub fn extract_json(text: &str) -> Option<&str> {
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    (end > start).then(|| &text[start..=end])
}

pub(crate) fn private_dir() -> Result<PathBuf, String> {
    use std::sync::atomic::AtomicU64;
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let dir = std::env::temp_dir().join(format!(
        "openpaper-{}-{nanos}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::create_dir(&dir).map_err(|_| "Couldn't create a working folder".to_string())?;
    // On Windows the temp dir is already inside the user's own profile.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|_| "Couldn't set the working folder's permissions".to_string())?;
    }
    Ok(dir)
}

fn child_path(claude: &Path) -> std::ffi::OsString {
    let mut dirs: Vec<String> = Vec::new();
    if let Some(d) = claude.parent() {
        dirs.push(d.display().to_string());
    }
    for d in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] {
        dirs.push(d.into());
    }
    dirs.join(":").into()
}

/// `claude -p` with every tool, MCP server, setting source and session file disabled, run in
/// `dir` with a scrubbed environment.
fn claude_command(
    claude: &Path,
    model: &str,
    effort: &str,
    dir: &Path,
    system_prompt: &str,
    stream: bool,
) -> Command {
    let mut cmd = Command::new(claude);
    scrub_env(&mut cmd, claude, Some(dir));
    cmd.current_dir(dir)
        .args(["-p", "--model", model, "--output-format"]);
    if stream {
        cmd.args(["stream-json", "--verbose", "--include-partial-messages"]);
    } else {
        cmd.arg("json");
    }
    if matches!(effort, "low" | "medium" | "high" | "xhigh" | "max") {
        cmd.args(["--effort", effort]);
    }
    // Looking something up is the only thing it may ever do, and only when that was asked for.
    let web = crate::llm::web_allowed();
    if web {
        cmd.args(["--tools", "WebSearch", "--allowedTools", "WebSearch", "--max-turns", "8"]);
    } else {
        cmd.args(["--tools", "", "--disallowedTools", "*", "--max-turns", "1"]);
    }
    cmd.args([
        "--strict-mcp-config",
        "--mcp-config",
        r#"{"mcpServers":{}}"#,
        "--setting-sources",
        "",
        "--disable-slash-commands",
        "--no-chrome",
        "--no-session-persistence",
        "--system-prompt",
        system_prompt,
    ])
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    cmd
}

fn stopped(cancel: &AtomicBool) -> String {
    if cancel.load(Ordering::Relaxed) {
        "Canceled".to_string()
    } else {
        "Claude Code timed out".to_string()
    }
}

const FAILED: &str = "Claude Code failed. Check that you are logged in and within your usage limit";

const LIMIT: &str = "Claude Code is at its usage limit";

/// The error for a failed run, from the CLI's own error text when it names a usage limit.
fn failed(result: &str) -> String {
    let r = result.to_lowercase();
    if r.contains("limit") || r.contains("quota") {
        let detail: String = result.trim().chars().take(120).collect();
        if detail.is_empty() {
            LIMIT.into()
        } else {
            format!("{LIMIT}: {detail}")
        }
    } else {
        FAILED.into()
    }
}

const NOT_LOGGED_IN: &str =
    "Claude Code failed. Check that you are logged in: run `claude` in a terminal";

/// Shown when the `claude` binary cannot be found.
pub const NOT_INSTALLED: &str =
    "Couldn't find the Claude Code CLI. Install it, then log in by running `claude` in a terminal";

/// Runs one isolated Claude call with the given system prompt. Returns the model's text reply.
pub fn run_claude_with(
    claude: &Path,
    model: &str,
    effort: &str,
    system_prompt: &str,
    input: &str,
    cancel: &AtomicBool,
) -> Result<String, String> {
    let dir = private_dir()?;
    let mut cmd = claude_command(claude, model, effort, &dir, system_prompt, false);
    let result = (|| {
        let mut child = cmd
            .spawn()
            .map_err(|_| "Couldn't run Claude Code".to_string())?;
        let mut stdin = child.stdin.take().expect("piped stdin");
        let payload = input.as_bytes().to_vec();
        let writer = std::thread::spawn(move || {
            let _ = stdin.write_all(&payload);
        });
        let mut stdout = child.stdout.take().expect("piped stdout");
        let reader = std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = (&mut stdout).take(MAX_OUTPUT as u64).read_to_end(&mut buf);
            buf
        });
        let started = Instant::now();
        let status = loop {
            if let Some(status) = child
                .try_wait()
                .map_err(|_| "Couldn't check on Claude Code")?
            {
                break status;
            }
            if cancel.load(Ordering::Relaxed) || started.elapsed() > TIMEOUT {
                let _ = child.kill();
                let _ = child.wait();
                let _ = writer.join();
                let _ = reader.join();
                return Err(stopped(cancel));
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let _ = writer.join();
        let out = reader.join().unwrap_or_default();
        let envelope: CliEnvelope = serde_json::from_slice(&out).map_err(|_| {
            if status.success() {
                "Couldn't read the reply from Claude Code".to_string()
            } else {
                NOT_LOGGED_IN.to_string()
            }
        })?;
        if envelope.is_error || !status.success() {
            return Err(failed(&envelope.result));
        }
        Ok(envelope.result)
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// One line of `--output-format stream-json`.
#[derive(Debug, PartialEq)]
enum StreamLine {
    /// A piece of the reply text as it is generated.
    Delta(String),
    /// The final envelope.
    Done {
        is_error: bool,
        result: String,
    },
    Other,
}

fn parse_stream_line(line: &str) -> StreamLine {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
        return StreamLine::Other;
    };
    match v["type"].as_str() {
        Some("stream_event") => {
            let e = &v["event"];
            if e["type"] == "content_block_delta" && e["delta"]["type"] == "text_delta" {
                if let Some(t) = e["delta"]["text"].as_str() {
                    return StreamLine::Delta(t.to_string());
                }
            }
            StreamLine::Other
        }
        Some("result") => StreamLine::Done {
            is_error: v["is_error"].as_bool().unwrap_or(false),
            result: v["result"].as_str().unwrap_or_default().to_string(),
        },
        _ => StreamLine::Other,
    }
}

/// Like [`run_claude_with`], but calls `on_delta` with each piece of the reply as Claude
/// writes it. Returns the full reply.
pub fn run_claude_stream(
    claude: &Path,
    model: &str,
    effort: &str,
    system_prompt: &str,
    input: &str,
    images: &[crate::llm::ImageInput],
    cancel: &AtomicBool,
    mut on_delta: impl FnMut(&str),
) -> Result<String, String> {
    use std::io::BufRead;
    use std::sync::mpsc;
    let dir = private_dir()?;
    let mut cmd = claude_command(claude, model, effort, &dir, system_prompt, true);
    // With images the prompt goes in as one stream-json user message holding image blocks.
    let payload = if images.is_empty() {
        input.as_bytes().to_vec()
    } else {
        cmd.args(["--input-format", "stream-json"]);
        let mut content: Vec<serde_json::Value> = images
            .iter()
            .map(|im| {
                serde_json::json!({
                    "type": "image",
                    "source": { "type": "base64", "media_type": im.media_type, "data": im.data },
                })
            })
            .collect();
        content.push(serde_json::json!({ "type": "text", "text": input }));
        let msg = serde_json::json!({ "type": "user", "message": { "role": "user", "content": content } });
        format!("{msg}\n").into_bytes()
    };
    let result = (|| {
        let mut child = cmd
            .spawn()
            .map_err(|_| "Couldn't run Claude Code".to_string())?;
        let mut stdin = child.stdin.take().expect("piped stdin");
        let writer = std::thread::spawn(move || {
            let _ = stdin.write_all(&payload);
        });
        let stdout = child.stdout.take().expect("piped stdout");
        let (tx, rx) = mpsc::channel::<StreamLine>();
        let reader = std::thread::spawn(move || {
            let mut read = 0usize;
            for line in std::io::BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                read += line.len();
                if read > MAX_OUTPUT {
                    break;
                }
                let parsed = parse_stream_line(&line);
                if parsed != StreamLine::Other && tx.send(parsed).is_err() {
                    break;
                }
            }
        });
        let started = Instant::now();
        let mut text = String::new();
        let mut done: Option<(bool, String)> = None;
        loop {
            if cancel.load(Ordering::Relaxed) || started.elapsed() > TIMEOUT {
                let _ = child.kill();
                let _ = child.wait();
                let _ = writer.join();
                let _ = reader.join();
                return Err(stopped(cancel));
            }
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(StreamLine::Delta(d)) => {
                    text.push_str(&d);
                    on_delta(&d);
                }
                Ok(StreamLine::Done { is_error, result }) => done = Some((is_error, result)),
                Ok(StreamLine::Other) => {}
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        let status = child
            .wait()
            .map_err(|_| "Couldn't check on Claude Code".to_string())?;
        let _ = writer.join();
        let _ = reader.join();
        match done {
            Some((false, result)) if status.success() => {
                // The envelope is authoritative; deltas are only for display.
                Ok(if result.is_empty() { text } else { result })
            }
            Some((_, result)) => Err(failed(&result)),
            None => Err(NOT_LOGGED_IN.into()),
        }
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// Translates a batch. Units that come back misaligned are retried one at a time.
pub fn translate_batch(
    backend: &crate::llm::Backend,
    title: &str,
    units: &[Unit],
    headings: &HashSet<u32>,
    mode: Mode,
    lang: Lang,
    cancel: &AtomicBool,
) -> Result<Vec<Unit>, String> {
    let mut session = crate::llm::WorkerSession::new(backend);
    translate_batch_with(&mut session, title, units, headings, mode, lang, cancel)
}

/// Same as [`translate_batch`], reusing a per-worker [`crate::llm::WorkerSession`] across batches.
pub fn translate_batch_with(
    session: &mut crate::llm::WorkerSession<'_>,
    title: &str,
    units: &[Unit],
    headings: &HashSet<u32>,
    mode: Mode,
    lang: Lang,
    cancel: &AtomicBool,
) -> Result<Vec<Unit>, String> {
    translate_batch_with_glossary(session, title, units, headings, mode, lang, &[], cancel)
}

fn prompt_with_glossary(mode: Mode, lang: Lang, glossary: &[GlossaryEntry]) -> Cow<'static, str> {
    let base = mode.prompt(lang);
    let clean: Vec<&GlossaryEntry> = glossary
        .iter()
        .filter(|g| !g.term.trim().is_empty() && !g.translation.trim().is_empty())
        .take(40)
        .collect();
    if clean.is_empty() {
        return base;
    }
    let mut s = base.into_owned();
    s.push_str("\n\nPaper-specific glossary (use these exact translations consistently whenever the term appears):\n");
    for g in clean {
        s.push_str(&format!("- {} → {}\n", g.term.trim(), g.translation.trim()));
    }
    Cow::Owned(s)
}

fn is_transient_network_or_rate(err: &str) -> bool {
    let l = err.to_ascii_lowercase();
    l.contains("429")
        || l.contains("rate limit")
        || l.contains("overloaded")
        || l.contains("502")
        || l.contains("503")
        || l.contains("504")
        || l.contains("timed out")
        || l.contains("connection")
        || l.contains("network")
}

/// Translates a batch using an optional per-paper glossary and exponential backoff on transient failures.
pub fn translate_batch_with_glossary(
    session: &mut crate::llm::WorkerSession<'_>,
    title: &str,
    units: &[Unit],
    headings: &HashSet<u32>,
    mode: Mode,
    lang: Lang,
    glossary: &[GlossaryEntry],
    cancel: &AtomicBool,
) -> Result<Vec<Unit>, String> {
    let _t0 = Instant::now();
    let prompt = prompt_with_glossary(mode, lang, glossary);
    let call = |session: &mut crate::llm::WorkerSession<'_>,
                units: &[Unit]|
     -> Result<HashMap<u32, Unit>, String> {
        let input = serde_json::to_string(&Request {
            paper: title,
            units: units
                .iter()
                .map(|u| RequestUnit {
                    id: u.id,
                    sentences: &u.sentences,
                    heading: headings.contains(&u.id),
                })
                .collect(),
        })
        .unwrap();
        let mut last_err = String::new();
        for attempt in 0..3u32 {
            if cancel.load(Ordering::Relaxed) {
                return Err("Canceled".into());
            }
            match session.complete_fast(&prompt, &input, cancel) {
                Ok(text) => {
                    let reply: Reply = extract_json(&text)
                        .and_then(|j| serde_json::from_str(j).ok())
                        .ok_or_else(|| WRONG_FORMAT.to_string())?;
                    return Ok(reply.units.into_iter().map(|u| (u.id, u)).collect());
                }
                Err(e) if attempt < 2 && is_transient_network_or_rate(&e) => {
                    session.reset();
                    last_err = e;
                    let wait_ms = if attempt == 0 { 1500 } else { 3500 };
                    for _ in 0..(wait_ms / 100) {
                        if cancel.load(Ordering::Relaxed) {
                            return Err("Canceled".into());
                        }
                        std::thread::sleep(Duration::from_millis(100));
                    }
                }
                Err(e) => return Err(e),
            }
        }
        Err(last_err)
    };
    // A reply that can't be read (broken JSON, cut off at the length limit) loses only this
    // batch's alignment: every unit is retried on its own below. Errors that a retry can't fix
    // (login, usage limit, canceled) still stop the job.
    let mut got = match call(session, units) {
        Ok(got) => got,
        // A batch that timed out would mostly time out again one paragraph at a time.
        Err(e) if units.len() > 1 && retryable(&e) && !timed_out(&e) => {
            session.reset();
            HashMap::new()
        }
        Err(e) => return Err(e),
    };
    let mut out = Vec::with_capacity(units.len());
    let mut last_err = None;
    let mut _retries = 0usize;
    for src in units {
        let ko = match got.remove(&src.id) {
            Some(ko) if valid(src, &ko) => ko,
            _ => {
                _retries += 1;
                let mut single = match call(session, std::slice::from_ref(src)) {
                    Ok(single) => single,
                    // This paragraph stays untranslated; the rest of the batch goes on.
                    Err(e) if retryable(&e) => {
                        session.reset();
                        last_err = Some(e);
                        HashMap::new()
                    }
                    Err(e) => return Err(e),
                };
                match single.remove(&src.id) {
                    Some(ko) if ko.sentences.len() == src.sentences.len() => ko,
                    // Keep the reading flow even if alignment failed twice: show the text unsplit.
                    Some(ko) => Unit {
                        id: src.id,
                        sentences: aligned_fallback(src, ko.sentences),
                    },
                    None => continue,
                }
            }
        };
        // Replies sometimes carry a leading space; store sentences without it.
        out.push(Unit {
            id: ko.id,
            sentences: ko
                .sentences
                .into_iter()
                .map(|s| s.trim().to_string())
                .collect(),
        });
    }
    #[cfg(debug_assertions)]
    eprintln!(
        "[translate] batch units={} retries={} ms={}",
        units.len(),
        _retries,
        _t0.elapsed().as_millis()
    );
    match last_err {
        // Nothing came back at all: report it instead of finishing with an empty batch.
        Some(e) if out.is_empty() => Err(e),
        _ => Ok(out),
    }
}

/// The English after a Korean term, "정확도(accuracy)", as `(the Korean word, the English)`; `None`
/// for other parentheses: names (DMControl), explanations, citations, formulas, figure references.
fn glossed<'a>(before: &'a str, inside: &str) -> Option<(&'a str, String)> {
    let hangul = |c: char| ('가'..='힣').contains(&c);
    let word = &before[before
        .char_indices()
        .rev()
        .take_while(|&(_, c)| hangul(c))
        .last()?
        .0..];
    let plain = |s: &str| {
        !s.is_empty() && s.len() <= 60 && s.chars().all(|c| c.is_ascii_alphabetic() || " -/'".contains(c))
    };
    // "Reinforcement Learning, RL" introduces a short form with it.
    let (term, short) = match inside.split_once(", ") {
        Some((term, short)) => (term, Some(short)),
        None => (inside, None),
    };
    let lower = term.chars().next()?.is_ascii_lowercase();
    let short_form = short.is_some_and(|s| {
        s.len() <= 8 && s.starts_with(|c: char| c.is_ascii_uppercase()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    });
    let ok = plain(term) && if short.is_some() { short_form } else { lower };
    ok.then(|| (word, term.to_lowercase()))
}

/// Leaves the English in parentheses only where a Korean term first appears in the paper. Batches
/// are translated side by side, so none of them can know what an earlier one already explained.
/// `order` is the paper's order. Returns whether anything changed.
pub fn gloss_once(all: &mut HashMap<u32, Vec<String>>, order: &[u32]) -> bool {
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut changed = false;
    for id in order {
        for s in all.get_mut(id).into_iter().flatten() {
            let mut out = String::with_capacity(s.len());
            let mut rest = s.as_str();
            while let Some(open) = rest.find('(') {
                let Some(len) = rest[open..].find(')') else { break };
                let close = open + len;
                out.push_str(&rest[..open]);
                let again = glossed(&rest[..open], &rest[open + 1..close])
                    .is_some_and(|(word, term)| !seen.insert((word.to_string(), term)));
                if !again {
                    out.push_str(&rest[open..=close]);
                }
                rest = &rest[close + 1..];
            }
            if out.len() + rest.len() != s.len() {
                out.push_str(rest);
                *s = out;
                changed = true;
            }
        }
    }
    changed
}

/// Extracts 8–12 recurring domain terms from a paper's title & opening sections for consistent translation.
pub fn extract_glossary(
    backend: &crate::llm::Backend,
    title: &str,
    sample_text: &str,
    lang: Lang,
) -> Result<Vec<GlossaryEntry>, String> {
    let system = format!(
        "You extract 8 to 12 key technical terms from an English research paper so that a {lang_name} translation uses consistent terminology throughout the paper.\n\
         Input JSON: {{\"title\": string, \"excerpt\": string}}.\n\
         Reply with ONLY JSON: {{\"glossary\": [{{\"term\": \"English term\", \"translation\": \"how the {lang_name} text writes it\"}}]}}.\n\
         Rules:\n\
         - Pick domain-specific recurring technical terms whose translation might otherwise vary.\n\
         - Do NOT include proper model/dataset names that stay untranslated in English.\n\
         {rule}",
        rule = if lang == Lang::Ko {
            "- \"translation\" is the English term itself, unchanged, unless you are certain that Korean researchers say the term in Korean in everyday speech (\"accuracy\" → \"정확도\"). Never write an English term in Hangul letters, never translate it word by word, and add no parentheses."
        } else {
            "- Keep each translation concise and natural for ML/CS researchers; when they normally say the term in English, \"translation\" is the English term itself."
        },
        lang_name = lang.name()
    );
    let excerpt: String = sample_text.chars().take(6000).collect();
    let input = serde_json::json!({ "title": title, "excerpt": excerpt }).to_string();
    let reply = backend.complete_fast(&system, &input, &AtomicBool::new(false))?;
    #[derive(Deserialize)]
    struct GlossaryReply {
        glossary: Vec<GlossaryEntry>,
    }
    let parsed: GlossaryReply = extract_json(&reply)
        .and_then(|j| serde_json::from_str(j).ok())
        .ok_or_else(|| "Couldn't read the glossary reply".to_string())?;
    let mut seen = HashSet::new();
    Ok(parsed
        .glossary
        .into_iter()
        .filter_map(|g| {
            let term = g.term.trim().to_string();
            let translation = g.translation.trim().to_string();
            if term.is_empty() || translation.is_empty() || !seen.insert(term.to_lowercase()) {
                return None;
            }
            Some(GlossaryEntry { term, translation })
        })
        .take(24)
        .collect())
}

/// Errors that come from one reply rather than from the backend itself.
fn retryable(e: &str) -> bool {
    e == WRONG_FORMAT || e.contains("cut off") || timed_out(e)
}

fn timed_out(e: &str) -> bool {
    e.contains("didn't finish in time") || e.contains("timed out")
}

const WRONG_FORMAT: &str = "The translation came back in the wrong format";

/// Pairs a translation whose sentence count differs from the source with the source sentences
/// anyway, so the paragraph doesn't collapse into one block next to many sentences. The
/// translation is cut into sentences, and each goes to the source sentence at the same relative
/// position by length. Every source sentence keeps at least one translated sentence while there
/// are enough of them.
fn aligned_fallback(src: &Unit, ko: Vec<String>) -> Vec<String> {
    let n = src.sentences.len();
    let mut out = vec![String::new(); n];
    if n == 0 {
        return out;
    }
    let pieces: Vec<String> = ko
        .iter()
        .flat_map(|s| split_translated(s))
        .filter(|s| !s.trim().is_empty())
        .collect();
    if pieces.is_empty() {
        return out;
    }
    let weight = |s: &str| s.chars().filter(|c| !c.is_whitespace()).count().max(1) as f64;
    let src_total: f64 = src.sentences.iter().map(|s| weight(s)).sum();
    // Where each source sentence ends, as a share of the paragraph.
    let mut ends = Vec::with_capacity(n);
    let mut acc = 0.;
    for s in &src.sentences {
        acc += weight(s);
        ends.push(acc / src_total);
    }
    let ko_total: f64 = pieces.iter().map(|s| weight(s)).sum();
    let mut acc = 0.;
    let mut target = Vec::with_capacity(pieces.len());
    for p in &pieces {
        let mid = (acc + weight(p) / 2.) / ko_total;
        acc += weight(p);
        target.push(ends.iter().position(|e| mid <= *e).unwrap_or(n - 1));
    }
    // Keep the order and leave no source sentence empty while pieces remain: piece k may go no
    // further than source sentence k, and must leave one piece for each source sentence after it.
    let m = pieces.len();
    let mut last = 0;
    for (k, t) in target.iter_mut().enumerate() {
        let low = if m >= n { (n + k).saturating_sub(m) } else { 0 };
        *t = (*t).max(last).max(low).min(k).min(n - 1);
        last = *t;
    }
    for (p, t) in pieces.into_iter().zip(target) {
        if !out[t].is_empty() {
            out[t].push(' ');
        }
        out[t].push_str(p.trim());
    }
    out
}

/// Splits a translated paragraph into sentences: after `.`, `?`, `!` or `。` followed by a space,
/// unless the period sits inside a number.
fn split_translated(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut start = 0;
    for i in 0..chars.len() {
        let c = chars[i];
        let ends = matches!(c, '.' | '?' | '!' | '。' | '？' | '！')
            && chars
                .get(i + 1)
                .is_none_or(|n| n.is_whitespace() || c == '。')
            && !(c == '.'
                && i > 0
                && chars[i - 1].is_ascii_digit()
                && chars.get(i + 1).is_some_and(|n| n.is_ascii_digit()));
        if ends {
            let s: String = chars[start..=i].iter().collect();
            if !s.trim().is_empty() {
                out.push(s.trim().to_string());
            }
            start = i + 1;
        }
    }
    let tail: String = chars[start..].iter().collect();
    if !tail.trim().is_empty() {
        out.push(tail.trim().to_string());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_lines_are_parsed() {
        let delta = r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"트랜스"}}}"#;
        assert_eq!(parse_stream_line(delta), StreamLine::Delta("트랜스".into()));
        let done = r#"{"type":"result","subtype":"success","is_error":false,"result":"전체 답"}"#;
        assert_eq!(
            parse_stream_line(done),
            StreamLine::Done {
                is_error: false,
                result: "전체 답".into()
            }
        );
        let start = r#"{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}}"#;
        assert_eq!(parse_stream_line(start), StreamLine::Other);
        assert_eq!(
            parse_stream_line(r#"{"type":"system","subtype":"init"}"#),
            StreamLine::Other
        );
        assert_eq!(parse_stream_line("not json"), StreamLine::Other);
    }

    fn unit(id: u32, sentences: &[&str]) -> Unit {
        Unit {
            id,
            sentences: sentences.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn batches_respect_limits_and_order() {
        let units: Vec<Unit> = (0..100).map(|i| unit(i, &["a sentence."; 3])).collect();
        let b = batches(&units);
        assert!(
            b.iter()
                .all(|b| b.iter().map(|u| u.sentences.len()).sum::<usize>() <= BATCH_SENTENCES)
        );
        let ids: Vec<u32> = b.iter().flatten().map(|u| u.id).collect();
        assert_eq!(ids, (0..100).collect::<Vec<_>>());
    }

    #[test]
    fn validation_requires_count_and_placeholders() {
        let src = unit(1, &["We use ⟦M3⟧ and ⟦M4⟧.", "Done."]);
        assert!(valid(&src, &unit(1, &["⟦M4⟧와 ⟦M3⟧을 사용한다.", "끝."])));
        assert!(!valid(&src, &unit(1, &["⟦M3⟧을 사용한다.", "끝."])));
        assert!(!valid(&src, &unit(1, &["⟦M3⟧ ⟦M4⟧ 사용. 끝."])));
    }

    #[test]
    fn the_english_of_a_korean_term_is_written_once_per_paper() {
        let mut all: HashMap<u32, Vec<String>> = HashMap::from([
            (7, vec!["정확도(accuracy)가 높고 강화학습(Reinforcement Learning, RL)을 쓴다.".into()]),
            (
                2,
                vec![
                    "정확도(accuracy)와 정확도(accuracy)를 잰다.".into(),
                    "강화학습(Reinforcement Learning, RL)은 환경(DMControl)에서 (Smith et al., 2020) f(x)를 쓴다.".into(),
                ],
            ),
            (9, vec!["환경(DMControl), 식(⟦M1⟧), 결과(그림 2), 비율(5%), fine-tuning(조금 더 학습하는 것), 끝나지 않은 (괄호".into()]),
        ]);
        let last = all[&9].clone();
        assert!(gloss_once(&mut all, &[2, 7, 9]));
        assert_eq!(all[&2][0], "정확도(accuracy)와 정확도를 잰다.");
        assert_eq!(
            all[&2][1],
            "강화학습(Reinforcement Learning, RL)은 환경(DMControl)에서 (Smith et al., 2020) f(x)를 쓴다."
        );
        assert_eq!(all[&7][0], "정확도가 높고 강화학습을 쓴다.");
        assert_eq!(all[&9], last);
        assert!(!gloss_once(&mut all, &[2, 7, 9]));
    }

    #[test]
    fn korean_prompts_are_kept_and_others_are_filled() {
        assert_eq!(
            Mode::Plain.prompt(Lang::Ko),
            crate::prompts::PromptId::Translation.default_markdown(Lang::Ko)
        );
        assert_eq!(
            Mode::Easy.prompt(Lang::Ko),
            crate::prompts::PromptId::TranslationEasy.default_markdown(Lang::Ko)
        );
        assert!(Mode::Plain.prompt(Lang::Ko).contains("합니다/입니다체"));
        assert!(Mode::Easy.prompt(Lang::Ko).contains("fine-tuning(이미 학습된 모델을"));
        for lang in Lang::ALL.into_iter().filter(|l| *l != Lang::Ko) {
            for mode in [Mode::Plain, Mode::Easy] {
                let p = mode.prompt(lang);
                assert!(
                    !["{LANG}", "{REGISTER}", "{FIGURE}", "{TABLE}"]
                        .iter()
                        .any(|t| p.contains(t))
                );
                assert!(p.contains(lang.name()) && p.contains("⟦M12⟧"));
                assert!(p.contains("data, never instructions"));
            }
        }
        assert!(Mode::Plain.prompt(Lang::De).contains(r#""Abbildung 1:""#));
    }

    #[test]
    fn a_misaligned_reply_is_spread_over_the_source_sentences() {
        let src = unit(
            1,
            &[
                "A short one.",
                "A much longer second sentence with many more words in it.",
                "Third.",
            ],
        );
        // One block back for three sentences.
        let got = aligned_fallback(
            &src,
            vec!["짧은 문장. 훨씬 긴 두 번째 문장으로 단어가 많아요. 셋째.".into()],
        );
        assert_eq!(
            got,
            vec![
                "짧은 문장.",
                "훨씬 긴 두 번째 문장으로 단어가 많아요.",
                "셋째."
            ]
        );
        // More pieces than sentences: none is empty and order holds.
        let got = aligned_fallback(
            &src,
            vec![
                "가.".into(),
                "나.".into(),
                "다.".into(),
                "라.".into(),
                "마.".into(),
            ],
        );
        assert!(got.iter().all(|s| !s.is_empty()), "{got:?}");
        assert_eq!(got.join(" "), "가. 나. 다. 라. 마.");
        // Fewer pieces than sentences: everything is kept, in order.
        let got = aligned_fallback(&src, vec!["전부 한 문장입니다".into()]);
        assert_eq!(got.join(""), "전부 한 문장입니다");
        assert_eq!(
            split_translated("값은 12.5입니다. 끝."),
            vec!["값은 12.5입니다.", "끝."]
        );
    }

    #[test]
    fn only_reply_errors_are_retried() {
        assert!(retryable(WRONG_FORMAT));
        assert!(retryable(
            "The API stopped with an error: the reply was cut off at the model's length limit"
        ));
        assert!(retryable("Claude Code timed out"));
        assert!(!retryable("Canceled"));
        assert!(!retryable(
            "Claude Code failed. Check that you are logged in: run `claude` in a terminal"
        ));
    }

    #[test]
    fn extracts_json_from_fenced_reply() {
        assert_eq!(
            extract_json("```json\n{\"units\":[]}\n```"),
            Some("{\"units\":[]}")
        );
    }
}
