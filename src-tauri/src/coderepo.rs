//! A paper's GitHub repository: downloading it, finding the functions and the settings in it, and
//! searching it. It is only read, never run.

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

const MAX_DOWNLOAD: usize = 120 << 20;
const MAX_FILE: usize = 400_000;
const MAX_NOTEBOOK: usize = 6 << 20;
const MAX_KEPT: usize = 24 << 20;
const EXTENSIONS: [&str; 20] = [
    "py", "cpp", "cc", "c", "h", "hpp", "cu", "cuh", "js", "ts", "rs", "go", "java", "jl", "m", "lua", "yaml", "yml", "toml", "sh",
];

/// `owner/name` of a GitHub address, or of that form itself.
pub fn repo_of(input: &str) -> Option<String> {
    static RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:(?:https?://)?(?:www\.)?github\.com/|git@github\.com:)?([a-z0-9][a-z0-9-]{0,38})/([a-z0-9._-]{1,100})(?:[/?#].*)?$").unwrap()
    });
    let c = RE.captures(input.trim())?;
    let name = c[2].trim_end_matches(".git").trim_end_matches('.');
    (!name.is_empty() && !name.chars().all(|c| c == '.')).then(|| format!("{}/{name}", &c[1]))
}

/// The branch or commit a GitHub address names (`…/tree/main/src`).
pub fn ref_of(input: &str) -> Option<String> {
    static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"github\.com/[^/]+/[^/]+/(?:tree|blob|commit)/([A-Za-z0-9._-]{1,100})(?:[/?#]|$)").unwrap());
    RE.captures(input.trim()).map(|c| c[1].to_string()).filter(|r| !r.contains(".."))
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Repo {
    /// `owner/name`.
    pub name: String,
    pub commit: String,
    pub files: BTreeMap<String, String>,
    pub readme: String,
}

/// Left out: nothing in them explains the paper.
fn skipped(path: &str) -> bool {
    path.to_lowercase().split('/').any(|p| {
        matches!(
            p,
            "tests" | "test" | "docs" | "doc" | "third_party" | "thirdparty" | "3rdparty" | "submodules" | "external" | "extern" | "vendor" | "node_modules"
                | "dist" | "build" | ".github" | "assets" | "setup.py" | "conftest.py" | "__init__.py"
        ) || p.starts_with("test_")
    })
}

fn extension(path: &str) -> String {
    path.rsplit('/').next().and_then(|n| n.rsplit_once('.')).map(|(_, e)| e.to_lowercase()).unwrap_or_default()
}

fn wanted(path: &str, size: usize) -> bool {
    if path.eq_ignore_ascii_case("readme.md") {
        return size <= MAX_FILE;
    }
    let ext = extension(path);
    let max = match ext.as_str() {
        // Their pictures are dropped once they are read.
        "ipynb" => MAX_NOTEBOOK,
        // Data and package lists are JSON too; only settings matter.
        "json" if ["config", "cfg", "param", "setting"].iter().any(|w| path.to_lowercase().contains(w)) => 60_000,
        e if EXTENSIONS.contains(&e) => MAX_FILE,
        _ => return false,
    };
    size <= max && !skipped(path)
}

/// The code cells of a Jupyter notebook as one Python file.
fn notebook(json: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let mut out = String::new();
    for (n, cell) in v["cells"].as_array()?.iter().enumerate().filter(|(_, c)| c["cell_type"] == "code") {
        let text = match &cell["source"] {
            serde_json::Value::String(s) => s.clone(),
            list => list.as_array()?.iter().filter_map(|l| l.as_str()).collect(),
        };
        if !text.trim().is_empty() {
            out.push_str(&format!("# %% [{}]\n{}\n\n", n + 1, text.trim_end()));
        }
    }
    (!out.is_empty()).then_some(out)
}

/// Reads the source files out of a GitHub `tar.gz`. Links, absolute paths and binaries are ignored;
/// nothing is written to disk.
pub(crate) fn unpack(reader: impl Read, cancel: &AtomicBool) -> Result<Repo, String> {
    let broken = |_| "Couldn't read the repository's archive".to_string();
    let mut tar = flate2::read::GzDecoder::new(reader).take((MAX_DOWNLOAD * 8) as u64);
    let mut repo = Repo::default();
    let mut head = [0u8; 512];
    let mut long_name: Option<String> = None;
    let mut kept = 0;
    let text = |b: &[u8]| String::from_utf8_lossy(b.split(|c| *c == 0).next().unwrap_or(b)).to_string();
    // `<length> path=<value>\n` records.
    let field = |b: &[u8], name: &str| {
        String::from_utf8_lossy(b).lines().find_map(|l| l.split_once(' ')?.1.strip_prefix(name)?.strip_prefix('=').map(String::from))
    };
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("Canceled".into());
        }
        if tar.read_exact(&mut head).is_err() || head.iter().all(|b| *b == 0) {
            break;
        }
        let size = usize::from_str_radix(text(&head[124..136]).trim(), 8).map_err(|_| broken(()))?;
        let padded = size.div_ceil(512) * 512;
        let kind = head[156];
        let prefix = text(&head[345..500]);
        let mut name = text(&head[..100]);
        if !prefix.is_empty() {
            name = format!("{prefix}/{name}");
        }
        if kind == b'0' || kind == 0 {
            name = long_name.take().unwrap_or(name);
        }
        let path = name.split_once('/').map_or("", |(_, p)| p).to_string();
        let source = matches!(kind, b'0' | 0) && kept + size <= MAX_KEPT && wanted(&path, size);
        if source || matches!(kind, b'x' | b'g' | b'L') && size <= 1 << 16 {
            let mut data = vec![0; padded];
            tar.read_exact(&mut data).map_err(|_| broken(()))?;
            data.truncate(size);
            match kind {
                b'x' => long_name = field(&data, "path").or(long_name),
                b'g' => repo.commit = field(&data, "comment").unwrap_or_default(),
                b'L' => long_name = Some(text(&data)),
                _ => {
                    let Ok(text) = String::from_utf8(data) else { continue };
                    let text = text.replace("\r\n", "\n");
                    if path.eq_ignore_ascii_case("readme.md") {
                        repo.readme = text;
                        continue;
                    }
                    let text = if extension(&path) == "ipynb" { notebook(&text) } else { Some(text) };
                    if let Some(text) = text {
                        kept += text.len();
                        repo.files.insert(path, text);
                    }
                }
            }
        } else if padded > 0 {
            std::io::copy(&mut (&mut tar).take(padded as u64), &mut std::io::sink()).map_err(|_| broken(()))?;
        }
    }
    repo.commit.retain(|c| c.is_ascii_hexdigit());
    Ok(repo)
}

/// The repository as it is at `at`: a branch, a commit or `HEAD`.
pub fn download(name: &str, at: &str, cancel: &AtomicBool) -> Result<Repo, String> {
    let offline = || "Couldn't download the repository from GitHub".to_string();
    let http = reqwest::blocking::Client::builder()
        .user_agent(concat!("openpaper/", env!("CARGO_PKG_VERSION"), " (paper reader)"))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| offline())?;
    let resp = http.get(format!("https://codeload.github.com/{name}/tar.gz/{at}")).send().map_err(|_| offline())?;
    if resp.status() == 404 {
        return Err("There is no public GitHub repository at this address".into());
    }
    if !resp.status().is_success() {
        return Err(offline());
    }
    let mut repo = unpack(resp.take(MAX_DOWNLOAD as u64), cancel)?;
    if repo.files.is_empty() {
        return Err("This repository has no source code yet".into());
    }
    repo.name = name.into();
    Ok(repo)
}

/// A function, class or settings file.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Part {
    pub path: String,
    pub name: String,
    /// The line that declares it, and the first line of its description.
    pub head: String,
    pub from: usize,
    pub to: usize,
}

pub fn parts(path: &str, text: &str) -> Vec<Part> {
    static PY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(\s*)(?:async\s+)?(?:def|class)\s+(\w+)").unwrap());
    static BRACE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^\s{0,8}(?:pub(?:\([a-z]+\))?\s+)?(?:func\s*\([^)]*\)\s*)?(?:[\w:<>,*&~\[\]\s]*[\s*&~:])?([A-Za-z_]\w*)\s*(?:<[^>]*>)?\([^;]*$").unwrap()
    });
    let lines: Vec<&str> = text.lines().collect();
    let part = |name: String, head: String, from: usize, to: usize| Part { path: path.into(), name, head, from: from + 1, to: to + 1 };
    let ext = extension(path);
    let ext = ext.as_str();
    let mut out = Vec::new();
    if matches!(ext, "yaml" | "yml" | "toml" | "json" | "sh") {
        if (3..=400).contains(&lines.len()) {
            out.push(part(path.rsplit('/').next().unwrap_or(path).into(), "settings".into(), 0, lines.len() - 1));
        }
        return out;
    }
    let indent = |l: &str| l.len() - l.trim_start().len();
    for (i, line) in lines.iter().enumerate() {
        if matches!(ext, "py" | "ipynb") {
            let Some(c) = PY.captures(line) else { continue };
            let own = c[1].len();
            let mut end = i;
            // The signature may run over several lines and close at the margin.
            let mut open = 0i32;
            for (k, l) in lines.iter().enumerate().skip(i) {
                let t = l.trim();
                if k > i && open <= 0 && !t.is_empty() && !t.starts_with('#') && indent(l) <= own {
                    break;
                }
                if !t.is_empty() {
                    end = k;
                }
                if k < i + 40 {
                    open += l.matches(['(', '[']).count() as i32 - l.matches([')', ']']).count() as i32;
                } else {
                    open = 0;
                }
            }
            let about = lines[i..=end].iter().skip(1).map(|l| l.trim()).find(|l| l.starts_with("\"\"\"") || l.starts_with("'''"));
            let about = about.map(|l| l.trim_matches(['"', '\''])).filter(|l| !l.is_empty()).map(|l| format!(" — {l}")).unwrap_or_default();
            out.push(part(c[2].into(), format!("{}{about}", line.trim()), i, end));
        } else {
            let Some(c) = BRACE.captures(line) else { continue };
            let first = line.split_whitespace().next().unwrap_or("");
            if matches!(&c[1], "if" | "for" | "while" | "switch" | "return" | "catch" | "else" | "sizeof") || matches!(first, "return" | "else" | "case" | "new" | "throw") {
                continue;
            }
            let (mut depth, mut seen, mut end) = (0i32, false, i);
            for (k, l) in lines.iter().enumerate().skip(i).take(1500) {
                if !seen && (l.contains(';') || k > i + 12) {
                    break;
                }
                seen |= l.contains('{');
                depth += l.matches('{').count() as i32 - l.matches('}').count() as i32;
                end = k;
                if seen && depth <= 0 {
                    break;
                }
            }
            if seen && end > i {
                out.push(part(c[1].into(), line.trim().into(), i, end));
            }
        }
    }
    out
}

pub(crate) fn words(s: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut before = ' ';
    for c in s.chars() {
        if !c.is_alphanumeric() || c.is_uppercase() && before.is_lowercase() {
            out.push(String::new());
        }
        if c.is_alphanumeric() {
            out.last_mut().unwrap().extend(c.to_lowercase());
        }
        before = c;
    }
    out.retain(|w| w.len() >= 3);
    out
}

/// A place where the code sets a value: a line of a settings file, an argument's default, a keyword.
#[derive(Clone, Debug, PartialEq)]
pub struct Value {
    pub path: String,
    pub line: usize,
    pub text: String,
}

/// Words that name a setting, in papers and code alike.
const SETTING: [&str; 62] = [
    "lr", "learning", "rate", "batch", "epoch", "epochs", "step", "steps", "decay", "beta", "betas", "dim", "dims", "dimension", "depth", "layer", "layers",
    "head", "heads", "hidden", "dropout", "warmup", "ema", "tau", "gamma", "discount", "temperature", "clip", "clipping", "size", "horizon", "samples", "optimizer",
    "adam", "adamw", "sgd", "schedule", "scheduler", "coef", "coefficient", "weight", "noise", "sigma", "patch", "resolution", "iterations", "latent", "channels",
    "width", "lambda", "momentum", "buffer", "capacity", "repeat", "alpha", "embed", "embedding", "seed", "window", "stride", "kernel", "threshold",
];

/// Lowercase words of two letters or more (`batch_size` → `batch`, `size`; `lrStep` → `lr`, `step`).
fn short_words(s: &str) -> HashSet<String> {
    static CAMEL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"([a-z])([A-Z])").unwrap());
    CAMEL
        .replace_all(s, "$1 $2")
        .to_lowercase()
        .split(|c: char| !c.is_alphabetic())
        .filter(|w| w.len() >= 2)
        .map(String::from)
        .collect()
}

pub(crate) fn setting_words(s: &str) -> usize {
    short_words(s).iter().filter(|w| SETTING.contains(&w.as_str())).count()
}

/// The values the code sets that a paper may report, the likeliest up to `max` characters, in file order.
pub fn values(repo: &Repo, paper: &str, max: usize) -> Vec<Value> {
    static CONFIG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"^\s*"?[\w./-]+"?\s*[:=]\s*[^\s#{\[|>&].*$|^\s*"?[\w./-]+"?\s*[:=]\s*\[[^\]]*\]"#).unwrap());
    static SET: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"\b[A-Za-z_]\w+\s*(?::\s*[\w\[\]., |]+?)?\s*=\s*(?:-?\.?\d[\w.+*/ -]*|\(?-?\d[^)]*\)|\[-?\d[^\]]*\]|True\b|False\b|"[^"]{1,30}"|'[^']{1,30}')"#).unwrap()
    });
    static FLAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"--?[A-Za-z][\w-]+[ =]\S|^\s*(?:export\s+)?[A-Z][A-Z_]+=\S").unwrap());
    let known = short_words(paper);
    let mut all: Vec<(f32, Value)> = Vec::new();
    for (path, text) in &repo.files {
        let low = path.to_lowercase();
        let config = ["config", "cfg", "conf", "param", "arg", "option", "setting", "train"].iter().any(|w| low.contains(w));
        let aside = ["util", "eval", "demo", "vis", "tool", "baseline", "dataset", "example"].iter().any(|w| low.contains(w));
        let place = if config { 1.5 } else { 0. } - if aside { 1. } else { 0. };
        let ext = extension(path);
        let lines: Vec<&str> = text.lines().collect();
        for (i, line) in lines.iter().enumerate() {
            let t = line.trim();
            if t.is_empty() || t.starts_with(['#', '/', '*']) {
                continue;
            }
            let mut text = t.to_string();
            let ok = match ext.as_str() {
                "yaml" | "yml" | "toml" | "json" => CONFIG.is_match(line),
                "sh" => FLAG.is_match(line),
                "py" | "ipynb" => {
                    // An argument whose default is on a line of its own is shown with its name.
                    if !t.contains("add_argument") && t.contains("default") && !t.contains("--") {
                        if let Some(k) = (i.saturating_sub(4)..i).rev().find(|k| lines[*k].contains("--")) {
                            text = format!("{} {t}", lines[k..i].iter().map(|l| l.trim()).collect::<Vec<_>>().join(" "));
                        }
                    }
                    !["assert", "if ", "elif ", "for ", "while ", "return", "import", "from ", "print", "raise"].iter().any(|w| t.starts_with(w)) && SET.is_match(t)
                }
                _ => t.contains('=') && SET.is_match(t),
            };
            let named = setting_words(&text);
            // Everything a settings file sets as a number counts; elsewhere its name has to say so.
            let plain = matches!(ext.as_str(), "yaml" | "yml" | "toml" | "json" | "sh") && t.chars().any(|c| c.is_ascii_digit());
            if !ok || named == 0 && !plain {
                continue;
            }
            let said = short_words(&text).iter().filter(|w| known.contains(*w)).count();
            let score = (named.min(3) as f32) + (said.min(4) as f32) * 0.5 + place;
            all.push((score, Value { path: path.clone(), line: i + 1, text: text.chars().take(200).collect() }));
        }
    }
    all.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut size = 0;
    let mut out: Vec<Value> = all
        .into_iter()
        .map(|(_, v)| v)
        .take_while(|v| {
            size += v.path.len() + v.text.len() + 12;
            size <= max
        })
        .collect();
    out.sort_by(|a, b| (&a.path, a.line).cmp(&(&b.path, b.line)));
    out
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Found {
    pub path: String,
    pub line: usize,
    pub text: String,
}

/// Lines with `query`, without regard to case; `whole` finds only the name itself, as written.
pub fn search(repo: &Repo, query: &str, whole: bool) -> Vec<Found> {
    let q = query.trim();
    if q.chars().count() < 2 {
        return Vec::new();
    }
    let word = if whole { format!(r"\b{}\b", regex::escape(q)) } else { format!("(?i){}", regex::escape(q)) };
    let Ok(re) = Regex::new(&word) else { return Vec::new() };
    repo.files
        .iter()
        .flat_map(|(path, text)| {
            text.lines()
                .enumerate()
                .filter(|(_, l)| re.is_match(l))
                .map(|(i, l)| Found { path: path.clone(), line: i + 1, text: l.trim().chars().take(200).collect() })
        })
        .take(200)
        .collect()
}

/// Every file with its number of lines, and every function, to be browsed.
#[derive(Serialize, Clone, Debug)]
pub struct Tree {
    pub files: Vec<(String, usize)>,
    pub parts: Vec<Part>,
}

pub fn tree(repo: &Repo) -> Tree {
    Tree {
        files: repo.files.iter().map(|(p, t)| (p.clone(), t.lines().count())).collect(),
        parts: repo.files.iter().flat_map(|(p, t)| parts(p, t)).collect(),
    }
}

/// The repository last read, so that opening one file after another doesn't read all of it again.
static LAST: Mutex<Option<Arc<Repo>>> = Mutex::new(None);

pub fn remember(repo: Arc<Repo>) {
    *LAST.lock().unwrap() = Some(repo);
}

pub fn remembered(name: &str, commit: &str) -> Option<Arc<Repo>> {
    LAST.lock().unwrap().clone().filter(|r| r.name == name && r.commit == commit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repository_addresses() {
        for a in ["https://github.com/isl-org/DPT", "github.com/isl-org/DPT/tree/main/dpt", "git@github.com:isl-org/DPT.git", "isl-org/DPT", "https://github.com/isl-org/DPT.git#readme"] {
            assert_eq!(repo_of(a).as_deref(), Some("isl-org/DPT"), "{a}");
        }
        for a in ["https://gitlab.com/a/b", "github.com/onlyowner", "a/../b", "https://evil.com/github.com/a/b", ""] {
            assert_eq!(repo_of(a), None, "{a}");
        }
        assert_eq!(ref_of("https://github.com/a/b/tree/dev-2/src").as_deref(), Some("dev-2"));
        assert_eq!(ref_of("https://github.com/a/b"), None);
        assert_eq!(ref_of("https://github.com/a/b/tree/../x"), None);
    }

    #[test]
    fn functions_and_their_lines() {
        let py = "import x\n\nclass Net(nn.Module):\n    \"\"\"The policy.\"\"\"\n    def forward(\n        self, x,\n    ):\n        y = x\n\n        return y\n\n    def loss(self): return 1\n\ndef free(a):\n    # note\n    return a\n";
        let got: Vec<_> = parts("m/net.py", py).into_iter().map(|p| (p.name, p.from, p.to)).collect();
        assert_eq!(got, [("Net".into(), 3, 12), ("forward".into(), 5, 10), ("loss".into(), 12, 12), ("free".into(), 14, 16)]);
        assert!(parts("m/net.py", py)[0].head.ends_with("— The policy."));
        let cpp = "#include <a>\nfloat blend(float a,\n  float b) {\n  if (a) {\n    return b;\n  }\n  return a;\n}\nint x = f(3);\n";
        let got: Vec<_> = parts("r.cpp", cpp).into_iter().map(|p| (p.name, p.from, p.to)).collect();
        assert_eq!(got, [("blend".to_string(), 2, 8)]);
        let rs = "impl A {\n    pub(crate) fn go<T>(&self) -> T {\n        run(|| {\n            1\n        })\n    }\n}\n";
        assert!(parts("a.rs", rs).iter().any(|p| (p.name.as_str(), p.from, p.to) == ("go", 2, 6)));
        assert_eq!(parts("c/base.yaml", "a: 1\nb: 2\nlr: 3\n").len(), 1);
    }

    fn tar(entries: &[(&str, u8, &[u8])]) -> Vec<u8> {
        use std::io::Write;
        let mut out = Vec::new();
        for (name, kind, data) in entries {
            let mut h = [0u8; 512];
            h[..name.len()].copy_from_slice(name.as_bytes());
            h[124..135].copy_from_slice(format!("{:011o}", data.len()).as_bytes());
            h[156] = *kind;
            out.extend(h);
            out.extend(*data);
            out.resize(out.len().div_ceil(512) * 512, 0);
        }
        out.resize(out.len() + 1024, 0);
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(&out).unwrap();
        gz.finish().unwrap()
    }

    #[test]
    fn an_archive_is_read_without_its_tests_links_and_binaries() {
        let a = tar(&[
            ("pax_global_header", b'g', b"52 comment=0123456789abcdef0123456789abcdef01234567\n"),
            ("DPT-HEAD/", b'5', b""),
            ("DPT-HEAD/dpt/net.py", b'0', b"def a():\r\n    pass\n"),
            ("DPT-HEAD/tests/test_net.py", b'0', b"def t(): pass"),
            ("DPT-HEAD/w.pt", b'0', &[0; 700]),
            ("DPT-HEAD/link.py", b'2', b""),
            ("x", b'x', b"24 path=DPT-HEAD/long/n.py\n"),
            ("DPT-HEAD/cut", b'0', b"x = 1\n"),
        ]);
        let r = unpack(&a[..], &AtomicBool::new(false)).unwrap();
        assert_eq!(r.commit, "0123456789abcdef0123456789abcdef01234567");
        assert_eq!(r.files.keys().collect::<Vec<_>>(), ["dpt/net.py", "long/n.py"]);
        assert_eq!(r.files["dpt/net.py"], "def a():\n    pass\n");
        assert!(unpack(&b"not an archive"[..], &AtomicBool::new(false)).map_or(true, |r| r.files.is_empty()));
    }

    fn repo(files: &[(&str, &str)]) -> Repo {
        Repo { files: files.iter().map(|(p, t)| (p.to_string(), t.to_string())).collect(), ..Repo::default() }
    }

    #[test]
    fn a_notebook_is_read_as_its_code() {
        let json = r##"{"cells":[{"cell_type":"markdown","source":["# T"]},{"cell_type":"code","source":["def f(x):\n","    return x\n"],"outputs":[{"data":"…"}]},{"cell_type":"code","source":"y = 1"}]}"##;
        assert_eq!(notebook(json).unwrap(), "# %% [2]\ndef f(x):\n    return x\n\n# %% [3]\ny = 1\n\n");
        assert_eq!(parts("a.ipynb", &notebook(json).unwrap()).len(), 1);
        assert!(notebook("{}").is_none());
        assert!(wanted("configs/base.json", 900) && !wanted("data/list.json", 900) && wanted("README.md", 10) && !wanted("docs/a.py", 10));
    }

    #[test]
    fn values_are_found_where_code_sets_them() {
        let r = repo(&[
            ("cfg/base.yaml", "# lr: 9\nlr: 3e-4\nname: run\noptimizer:\n  betas: [0.9, 0.95]\n"),
            ("train.py", "p.add_argument('--batch-size',\n    type=int,\n    default=256)\nif step == 3:\n    x = 1\nclass C:\n    hidden_dim: int = 768\n"),
            ("run.sh", "python train.py --warmup 500\necho done\n"),
        ]);
        let got: Vec<_> = values(&r, "learning rate", 9000).into_iter().map(|v| (v.path, v.line)).collect();
        let want = [("cfg/base.yaml", 2), ("cfg/base.yaml", 5), ("run.sh", 1), ("train.py", 3), ("train.py", 7)];
        assert_eq!(got, want.map(|(p, l)| (p.to_string(), l)));
        assert!(values(&r, "", 9000).iter().any(|v| v.text.contains("--batch-size") && v.text.contains("256")));
        assert!(values(&r, "", 60).len() < 5);
    }

    #[test]
    fn names_and_words_are_searched() {
        let r = repo(&[("a.py", "def loss(x):\n    return x\n\ny = loss(1)\nmy_loss = 2\nLoss = 3\n")]);
        assert_eq!(search(&r, "loss", true).iter().map(|f| f.line).collect::<Vec<_>>(), [1, 4]);
        assert_eq!(search(&r, "loss", false).len(), 4);
        assert!(search(&r, "x", false).is_empty());
        let t = tree(&r);
        assert_eq!((t.files[0].1, t.parts.len()), (6, 1));
    }
}
