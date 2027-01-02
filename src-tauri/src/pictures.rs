//! The pictures of a saved paper, given to a window one at a time as it shows them.
//!
//! A paper's file holds its pictures inside its text, which makes nearly all of its size (up to 60 MB). Handing
//! that to a window each time a paper is opened made opening it slow, so the window gets the text with an address
//! in place of each picture. The address says where in the file the picture is; the file stays as it is.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, Weak};

use base64::Engine;
use memchr::memmem;

/// The scheme of the addresses, also named in `tauri.conf.json` (`img-src`) and `src/pictures.ts`.
pub const SCHEME: &str = "rdpic";

const START: &[u8] = b"data:image/";
const BASE64: &str = ";base64,";
/// A smaller picture is left where it is: asking for it would take longer.
const SMALL: usize = 2_000;

/// One picture in the JSON of a paper: from `at` on, `len` bytes, of which the base64 starts at `body`.
struct Found<'a> {
    at: usize,
    len: usize,
    mime: &'a str,
    body: &'a [u8],
}

fn found(json: &[u8]) -> impl Iterator<Item = Found<'_>> {
    let mut from = 0;
    std::iter::from_fn(move || loop {
        let at = from + memmem::find(&json[from..], START)?;
        from = at + START.len();
        let head = &json[from..json.len().min(from + 40)];
        let Some(cut) = memmem::find(head, BASE64.as_bytes()) else { continue };
        let body_at = from + cut + BASE64.len();
        let Ok(mime) = std::str::from_utf8(&head[..cut]) else { continue };
        if !mime.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.')) {
            continue;
        }
        // It ends with the string it is in, or with the mark around a picture in a table cell.
        let end = memchr::memchr2(b'"', 0xE2, &json[body_at..]).map_or(json.len(), |n| body_at + n);
        let body = &json[body_at..end];
        if body.len() < SMALL {
            continue;
        }
        from = end;
        return Some(Found { at, len: end - at, mime, body });
    })
}

/// The PDFs whose pages were last asked for, and who waits for one.
#[derive(Default)]
struct Desk {
    /// The newest last. The same PDF is open once for each of those drawing from it.
    open: Vec<(String, crate::pdfkit::Pages)>,
    /// What they read from, held by them: one file for all that have the same open.
    files: Vec<(String, Weak<Vec<u8>>)>,
    waiting: Vec<u64>,
    asked: u64,
    drawing: usize,
    /// Goes up when a PDF is read anew: one still being drawn from is then not kept.
    renewed: u64,
}

static DESK: Mutex<Option<Desk>> = Mutex::new(None);
static FREE: Condvar = Condvar::new();
/// Two beside each other, each for two at a time.
const OPEN_MOST: usize = 4;
/// So that one page that takes a second doesn't hold up all others.
const DRAWING_MOST: usize = 2;

fn desk<T>(with: impl FnOnce(&mut Desk) -> T) -> T {
    with(DESK.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Desk::default))
}

/// The page that `/page/<paper>/<number from 0>` asks for, as JPEG: shown until the window has drawn it itself. `read` gives the paper's PDF.
/// The last one asked for comes first: those before it may have been scrolled past.
pub fn page_picture(path: &str, read: impl Fn(&str) -> Option<Vec<u8>>) -> Option<(String, Vec<u8>)> {
    let (id, page) = path.strip_prefix("/page/")?.split_once('/')?;
    let (id, page) = (crate::link::percent_decode(id), page.parse::<usize>().ok()?);
    let (held, renewed) = {
        let mut lock = DESK.lock().unwrap_or_else(|e| e.into_inner());
        let d = lock.get_or_insert_with(Desk::default);
        d.asked += 1;
        let me = d.asked;
        d.waiting.push(me);
        loop {
            let d = lock.get_or_insert_with(Desk::default);
            if d.drawing < DRAWING_MOST && d.waiting.iter().max() == Some(&me) {
                d.waiting.retain(|&w| w != me);
                d.drawing += 1;
                break (d.open.iter().position(|(x, _)| *x == id).map(|i| d.open.remove(i).1), d.renewed);
            }
            lock = FREE.wait(lock).unwrap_or_else(|e| e.into_inner());
        }
    };
    // Given back also when drawing fails.
    struct Seat;
    impl Drop for Seat {
        fn drop(&mut self) {
            desk(|d| d.drawing -= 1);
            FREE.notify_all();
        }
    }
    let _seat = Seat;
    // Another may draw as well, and the next in line is not the one that is told.
    FREE.notify_all();
    let pages = match held {
        Some(pages) => pages,
        None => {
            let shared = desk(|d| d.files.iter().find(|(x, _)| *x == id).and_then(|(_, f)| f.upgrade()));
            let bytes = match shared {
                Some(bytes) => bytes,
                None => {
                    let bytes = Arc::new(read(&id)?);
                    desk(|d| {
                        d.files.retain(|(x, f)| *x != id && f.strong_count() > 0);
                        if d.renewed == renewed {
                            d.files.push((id.clone(), Arc::downgrade(&bytes)));
                        }
                    });
                    bytes
                }
            };
            crate::pdfkit::Pages::new(bytes)?
        }
    };
    let picture = pages.picture(page, 1000.);
    desk(|d| {
        if d.renewed == renewed {
            d.open.push((id, pages));
            if d.open.len() > OPEN_MOST {
                d.open.remove(0);
            }
        }
    });
    Some(("image/jpeg".to_string(), picture?))
}

/// The window reads this paper's PDF anew: it may be another file by now.
pub fn close_pages(id: &str) {
    desk(|d| {
        d.renewed += 1;
        d.open.retain(|(x, _)| x != id);
        d.files.retain(|(x, _)| x != id);
    });
}

/// The picture at `path`, no longer than the `most` pixels asked for with `?most=`. One made smaller is kept in `kept`, a folder the system may empty.
pub fn sized(path: &str, query: Option<&str>, kept: Option<&Path>, whole: impl Fn() -> Option<(String, Vec<u8>)>) -> Option<(String, Vec<u8>)> {
    let Some(most) = query.and_then(|q| q.strip_prefix("most=")).and_then(|n| n.parse::<usize>().ok()).filter(|n| (100..=8000).contains(n)) else {
        return whole();
    };
    let png = || "image/png".to_string();
    // What it is and where it came from, without the paper's ID, which can change.
    let name: String = path.trim_start_matches('/').split('/').skip(2).chain([most.to_string().as_str()]).collect::<Vec<_>>().join("-");
    let file = kept.filter(|_| name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'+' | b'.'))).map(|dir| dir.join(name + ".png"));
    if let Some(bytes) = file.as_ref().and_then(|f| std::fs::read(f).ok()) {
        return Some((png(), bytes));
    }
    let (mime, bytes) = whole()?;
    let Some(small) = crate::pdfkit::shrink(&bytes, most) else { return Some((mime, bytes)) };
    if let Some(file) = file {
        let _ = file.parent().map(std::fs::create_dir_all);
        // Written beside and moved there, so that a half-written one is never read.
        let part = file.with_extension(format!("{:?}.part", std::thread::current().id()).replace(['(', ')'], ""));
        if std::fs::write(&part, &small).is_ok() {
            let _ = std::fs::rename(&part, &file);
        }
    }
    Some((png(), small))
}

/// Tells one picture from another without reading all of it.
fn mark(body: &[u8]) -> u32 {
    let part = body.len().min(600);
    let parts = [&body[..part], &body[(body.len() - part) / 2..][..part], &body[body.len() - part..]];
    parts.concat().iter().fold(0x811c_9dc5, |h: u32, b| (h ^ u32::from(*b)).wrapping_mul(0x0100_0193))
}

/// A length of an SVG's first tag in pixels, such as `width="432pt"`. Shares of the window tell nothing.
fn length(tag: &str, name: &str) -> Option<u32> {
    let value = tag.split_once(&format!(" {name}="))?.1;
    let value = value.get(1..)?.split(['"', '\'']).next()?.trim();
    let digits = value.trim_end_matches(|c: char| c.is_ascii_alphabetic() || c == '%');
    let unit = match &value[digits.len()..] {
        "" | "px" => 1.0,
        "pt" => 4.0 / 3.0,
        _ => return None,
    };
    Some((digits.parse::<f64>().ok()? * unit).round() as u32)
}

/// Width and height of a picture, so that its place is kept until it is there.
fn size(mime: &str, body: &[u8]) -> Option<(u32, u32)> {
    let start = |n: usize| base64::engine::general_purpose::STANDARD.decode(&body[..body.len().min(n) / 4 * 4]).ok();
    match mime {
        "png" => {
            let b = start(64)?;
            let n = |at: usize| Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?));
            Some((n(16)?, n(20)?))
        }
        "jpeg" | "jpg" => {
            let b = start(120_000)?;
            let mut at = 2;
            loop {
                let (kind, len) = (*b.get(at + 1)?, usize::from(u16::from_be_bytes([*b.get(at + 2)?, *b.get(at + 3)?])));
                if b[at] != 0xFF {
                    return None;
                }
                if matches!(kind, 0xC0..=0xCF) && !matches!(kind, 0xC4 | 0xC8 | 0xCC) {
                    let n = |i: usize| Some(u32::from(u16::from_be_bytes([*b.get(i)?, *b.get(i + 1)?])));
                    return Some((n(at + 7)?, n(at + 5)?));
                }
                at += 2 + len;
            }
        }
        "svg+xml" => {
            let b = start(8_000)?;
            let text = String::from_utf8_lossy(&b);
            let tag = text.split_once("<svg")?.1.split('>').next()?.replace(['\n', '\t'], " ");
            Some((length(&tag, "width")?, length(&tag, "height")?))
        }
        _ => None,
    }
    .filter(|(w, h)| *w > 0 && *h > 0)
}

/// The paper's JSON with an address in place of each picture.
pub fn addressed(json: String, id: &str) -> String {
    let bytes = json.as_bytes();
    let mut out = String::new();
    let mut from = 0;
    for f in found(bytes) {
        let (w, h) = size(f.mime, f.body).unwrap_or_default();
        out.push_str(&json[from..f.at]);
        out.push_str(&format!("{SCHEME}://paper/{id}/{}/{}/{:08x}/{w}x{h}/{}", f.at, f.len, mark(f.body), f.mime));
        from = f.at + f.len;
    }
    if from == 0 {
        return json;
    }
    out.push_str(&json[from..]);
    out
}

/// The picture an address (its path) names: its kind and its bytes. `file` gives the file of a paper.
pub fn read(path: &str, file: impl Fn(&str) -> Option<std::path::PathBuf>) -> Option<(String, Vec<u8>)> {
    let mut parts = path.trim_start_matches('/').split('/');
    let file = file(parts.next()?)?;
    let at: u64 = parts.next()?.parse().ok()?;
    let len: usize = parts.next()?.parse().ok()?;
    let want = u32::from_str_radix(parts.next()?, 16).ok()?;
    let text = there(&file, at, len, want).or_else(|| moved(&file, len, want))?;
    let (mime, body) = text.strip_prefix("data:")?.split_once(BASE64)?;
    Some((mime.to_string(), base64::engine::general_purpose::STANDARD.decode(body).ok()?))
}

fn there(file: &Path, at: u64, len: usize, want: u32) -> Option<String> {
    let mut f = File::open(file).ok()?;
    if at + len as u64 > f.metadata().ok()?.len() {
        return None;
    }
    f.seek(SeekFrom::Start(at)).ok()?;
    let mut text = vec![0; len];
    f.read_exact(&mut text).ok()?;
    let is_it = found(&text).next().is_some_and(|p| p.at == 0 && p.len == len && mark(p.body) == want);
    is_it.then(|| String::from_utf8(text).ok()).flatten()
}

/// The paper was saved again since the window got it, and the picture is elsewhere in the file now.
fn moved(file: &Path, len: usize, want: u32) -> Option<String> {
    let json = std::fs::read(file).ok()?;
    let f = found(&json).find(|p| p.len == len && mark(p.body) == want)?;
    String::from_utf8(json[f.at..f.at + f.len].to_vec()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picture(mime: &str, bytes: &[u8]) -> String {
        format!("data:image/{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    #[test]
    fn pictures_are_read_by_their_address() {
        let mut png = vec![0x89, b'P', b'N', b'G', 13, 10, 26, 10, 0, 0, 0, 13, b'I', b'H', b'D', b'R', 0, 0, 2, 0, 0, 0, 1, 0];
        png.extend((0..4000u32).map(|n| (n * 7 % 251) as u8));
        let mut jpeg = vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 1, 1, 0xFF, 0xC2, 0, 11, 8, 0, 90, 0, 120, 3, 0, 0, 0];
        jpeg.extend((0..3000u32).map(|n| (n * 11 % 241) as u8));
        let json = serde_json::json!({
            "text": "a \"data:image/ in the text; 그림 data:image/png;base64,abc",
            "images": [picture("png", &png), picture("png", b"tiny")],
            "cell": format!("앞 ⟦IMG:{}⟧ 뒤", picture("jpeg", &jpeg)),
        })
        .to_string();
        let dir = std::env::temp_dir().join(format!("openpaper-pictures-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("p.json");
        std::fs::write(&file, &json).unwrap();

        let short: serde_json::Value = serde_json::from_str(&addressed(json.clone(), "arxiv-1")).unwrap();
        let old: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(short["text"], old["text"]);
        assert_eq!(short["images"][1], old["images"][1]);
        let first = short["images"][0].as_str().unwrap();
        assert!(first.starts_with("rdpic://paper/arxiv-1/") && first.ends_with("/512x256/png"), "{first}");
        let cell = short["cell"].as_str().unwrap();
        assert!(cell.starts_with("앞 ⟦IMG:rdpic://") && cell.ends_with("/120x90/jpeg⟧ 뒤"), "{cell}");

        let get = |url: &str| read(url.strip_prefix("rdpic://paper").unwrap(), |id| (id == "arxiv-1").then(|| file.clone()));
        let in_cell = cell.split_once("IMG:").unwrap().1.split_once('⟧').unwrap().0;
        assert_eq!(get(first).unwrap(), ("image/png".to_string(), png.clone()));
        assert_eq!(get(in_cell).unwrap(), ("image/jpeg".to_string(), jpeg));
        let svg = |tag: &str| size("svg+xml", picture("svg+xml", format!("<?xml version=\"1.0\"?>\n<svg {tag}><path d=\"\"/></svg>").as_bytes()).split_once(',').unwrap().1.as_bytes());
        assert_eq!(svg("xmlns=\"x\"\n width=\"432pt\" height='288.0pt' viewBox=\"0 0 432 288\""), Some((576, 384)));
        assert_eq!(svg("stroke-width=\"3\" height=\"20\" width=\"10px\""), Some((10, 20)));
        assert!(svg("width=\"100%\" height=\"20\"").is_none() && svg("viewBox=\"0 0 1 1\"").is_none());
        // The file was written anew, with something before the picture.
        std::fs::write(&file, json.replacen("{", "{\"more\":\"글\",", 1)).unwrap();
        assert_eq!(get(first).unwrap().1, png);
        std::fs::write(&file, "{}").unwrap();
        assert!(get(first).is_none() && get("rdpic://paper/other/0/9/0/1x1/png").is_none() && get("rdpic://paper/arxiv-1/x").is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_huge_picture_is_given_as_small_as_it_is_shown_and_kept() {
        let icon = include_bytes!("../icons/icon.png").to_vec();
        let wide = |png: &[u8]| u32::from_be_bytes(png[16..20].try_into().unwrap());
        assert!(wide(&icon) > 300);
        let dir = std::env::temp_dir().join(format!("openpaper-small-{}", std::process::id()));
        let asked = std::cell::Cell::new(0);
        let whole = || {
            asked.set(asked.get() + 1);
            Some(("image/png".to_string(), icon.clone()))
        };
        let path = "/arxiv-1/10/20/0badcafe/1024x1024/png";
        assert_eq!(sized(path, None, Some(&dir), whole).unwrap().1, icon);
        assert_eq!(sized(path, Some("most=1"), Some(&dir), whole).unwrap().1, icon);
        let small = sized(path, Some("most=200"), Some(&dir), whole).unwrap();
        assert_eq!((small.0.as_str(), wide(&small.1)), ("image/png", 200));
        assert_eq!(asked.get(), 3);
        // Kept, also when the paper was written anew and the picture moved in it.
        assert_eq!(sized("/other/99/20/0badcafe/1024x1024/png", Some("most=200"), Some(&dir), whole).unwrap(), small);
        assert_eq!(asked.get(), 3);
        // What can't be made smaller is given as it is.
        assert_eq!(sized("/a/1/2/3/9x9/png", Some("most=200"), Some(&dir), || Some(("image/png".into(), b"no".to_vec()))).unwrap().1, b"no");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A PDF of upright pages 200 by 300, each black up to its own height, with what is outside the crop box left out. The last one is turned.
    fn pdf(heights: &[u32]) -> Vec<u8> {
        let n = heights.len();
        let mut objects = vec![
            "<</Type/Catalog/Pages 2 0 R>>".to_string(),
            format!("<</Type/Pages/Count {n}/Kids[{}]>>", (0..n).map(|i| format!("{} 0 R ", 3 + i * 2)).collect::<String>()),
        ];
        for (i, h) in heights.iter().enumerate() {
            let turned = if i + 1 == n { "/Rotate 90" } else { "" };
            objects.push(format!("<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 500]/CropBox[100 100 300 400]{turned}/Resources<<>>/Contents {} 0 R>>", 4 + i * 2));
            let draw = format!("0 g 100 100 200 {h} re f");
            objects.push(format!("<</Length {}>>stream\n{draw}\nendstream", draw.len()));
        }
        let (mut out, mut at) = ("%PDF-1.4\n".to_string(), Vec::new());
        for (i, o) in objects.iter().enumerate() {
            at.push(out.len());
            out += &format!("{} 0 obj{o}endobj\n", i + 1);
        }
        let xref = out.len();
        out += &format!("xref\n0 {}\n0000000000 65535 f \n", at.len() + 1);
        at.iter().for_each(|a| out += &format!("{a:010} 00000 n \n"));
        out += &format!("trailer<</Size {}/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF", at.len() + 1);
        out.into_bytes()
    }

    #[test]
    fn pages_are_pictured_as_they_are_shown() {
        let file = pdf(&[0, 300, 150, 30]);
        let reads = std::sync::atomic::AtomicUsize::new(0);
        let read = |id: &str| {
            reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            (id == "한 a").then(|| file.clone())
        };
        let ask = |n: &str| page_picture(&format!("/page/%ED%95%9C%20a/{n}"), read);
        let (kind, white) = ask("0").unwrap();
        assert!(kind == "image/jpeg" && white.starts_with(&[0xFF, 0xD8]));
        assert_eq!(size("jpeg", base64::engine::general_purpose::STANDARD.encode(&white).as_bytes()), Some((1000, 1500)));
        let (black, half) = (ask("1").unwrap().1, ask("2").unwrap().1);
        assert!(white != black && black != half && white != half);
        // Turned, not there, or no page at all.
        assert!(ask("3").is_none() && ask("4").is_none() && ask("x").is_none());
        assert!(page_picture("/page/other/0", read).is_none() && page_picture("/arxiv-1/1/2/3/4x5/png", read).is_none());
        // Opened once for all of these (and once in vain for the other), and anew after it was read anew.
        assert_eq!(reads.load(std::sync::atomic::Ordering::SeqCst), 2);
        close_pages("한 a");
        assert_eq!(ask("2").unwrap().1, half);
        assert_eq!(reads.load(std::sync::atomic::Ordering::SeqCst), 3);
        // Many at once: each gets its own page, and nobody waits forever.
        std::thread::scope(|s| {
            let asked: Vec<_> = (0..24).map(|i| s.spawn(move || (i % 3, ask(&(i % 3).to_string()).unwrap().1))).collect();
            for a in asked {
                let (n, got) = a.join().unwrap();
                assert!(got == *[&white, &black, &half][n]);
            }
        });
    }
}
