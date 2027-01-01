//! First pages of papers that are not on this Mac yet, for the lists they are found in. alphaXiv, which the hot papers come from
//! too, keeps a picture of the first page of most arXiv papers. Asked for with the paper's arXiv number and nothing else.

use crate::files::write_whole;
use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

const PICTURES: &str = "https://thumbnails.assets.alphaxiv.org/";
const MAX_BYTES: u64 = 6 * 1024 * 1024;
/// A picture takes about 100 KB. The oldest go first.
const KEEP: usize = 600;

fn http() -> &'static reqwest::blocking::Client {
    static CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::blocking::Client::builder()
            .user_agent(concat!("Readdikulus/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(12))
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("static client")
    })
}

/// `2310.16828v2` in number and version. None for anything that is not a number of today's kind: it goes into an address and a
/// file name.
fn parts(id: &str) -> Option<(&str, Option<u32>)> {
    let (bare, version) = match id.rsplit_once('v') {
        Some((bare, v)) => (bare, Some(v.parse().ok().filter(|v| (1..1000).contains(v))?)),
        None => (id, None),
    };
    let (month, number) = bare.split_once('.')?;
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    (month.len() == 4 && (4..=5).contains(&number.len()) && digits(month) && digits(number)).then_some((bare, version))
}

fn is_png(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
}

fn fetch(name: &str) -> Result<Option<Vec<u8>>, String> {
    use std::io::Read;
    let answer = http().get(format!("{PICTURES}{name}.png")).send().map_err(|e| e.to_string())?;
    match answer.status().as_u16() {
        200 => {}
        403 | 404 | 410 => return Ok(None),
        code => return Err(format!("HTTP {code}")),
    }
    let mut bytes = Vec::new();
    answer.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok((bytes.len() as u64 <= MAX_BYTES && is_png(&bytes)).then_some(bytes))
}

/// The picture from `dir`, or from alphaXiv and then kept there. None: it has none of this paper. An error is for now only.
pub fn front(dir: &Path, id: &str) -> Result<Option<Vec<u8>>, String> {
    let Some((bare, version)) = parts(id) else { return Ok(None) };
    let file = dir.join(format!("{bare}.png"));
    if let Some(bytes) = std::fs::read(&file).ok().filter(|b| is_png(b)) {
        return Ok(Some(bytes));
    }
    let mut tried = Vec::new();
    for v in [version.unwrap_or(1), 1, 2] {
        if tried.contains(&v) {
            continue;
        }
        tried.push(v);
        if let Some(bytes) = fetch(&format!("{bare}v{v}"))? {
            if std::fs::create_dir_all(dir).is_ok() && write_whole(&file, &bytes).is_ok() {
                prune(dir, KEEP);
            }
            return Ok(Some(bytes));
        }
    }
    Ok(None)
}

fn prune(dir: &Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<_> = entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "png"))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    if files.len() <= keep {
        return;
    }
    files.sort();
    for (_, path) in &files[..files.len() - keep] {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_arxiv_numbers_get_into_an_address() {
        assert_eq!(parts("2310.16828v2"), Some(("2310.16828", Some(2))));
        assert_eq!(parts("0704.0001"), Some(("0704.0001", None)));
        for odd in ["", "cs/0112017", "../etc.passwd", "2310.16828v", "2310.16828v0", "2310.1682/", "2310.168281", "２３１０.16828", "blog-v2"] {
            assert_eq!(parts(odd), None, "{odd}");
        }
    }

    #[test]
    fn kept_pictures_are_used_and_the_oldest_go() {
        let dir = std::env::temp_dir().join(format!("readdikulus-fronts-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let png = b"\x89PNG\r\n\x1a\n-";
        std::fs::write(dir.join("2310.16828.png"), png).unwrap();
        // From the folder, whatever the version, and without asking anyone.
        assert_eq!(front(&dir, "2310.16828v9").unwrap().as_deref(), Some(&png[..]));
        assert_eq!(front(&dir, "not a number").unwrap(), None);
        let day = Duration::from_secs(86_400);
        for (n, name) in ["a", "b", "c"].iter().enumerate() {
            let f = std::fs::File::create(dir.join(format!("{name}.png"))).unwrap();
            f.set_modified(std::time::SystemTime::now() - day * (9 - n as u32)).unwrap();
        }
        prune(&dir, 2);
        let left = |n: &str| dir.join(n).exists();
        assert!(left("2310.16828.png") && left("c.png") && !left("a.png") && !left("b.png"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    #[ignore = "asks alphaXiv"]
    fn live_front() {
        let dir = std::env::temp_dir().join(format!("readdikulus-front-{}", std::process::id()));
        assert!(front(&dir, "1706.03762").unwrap().is_some_and(|b| b.len() > 10_000));
        assert!(dir.join("1706.03762.png").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
