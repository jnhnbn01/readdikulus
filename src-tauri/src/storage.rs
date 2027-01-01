//! Disk usage inspection and safe cache cleanup for OpenPaper's local data directory.

use crate::annotations::SyncState;
use crate::lang::Lang;
use crate::library::{Library, Meta, check_suffix, code_suffix, guide_suffix, roadmap_suffix, summary_suffix, translation_suffix};
use crate::model::{Block, Doc};
use crate::translate::Mode;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PaperStorage {
    pub id: String,
    pub title: String,
    pub source: String,
    pub added_at: u64,
    pub total_bytes: u64,
    pub doc_bytes: u64,
    pub images_bytes: u64,
    pub images_count: usize,
    pub translations_bytes: u64,
    pub ai_cache_bytes: u64,
    pub annotations_bytes: u64,
    pub has_zotero_link: bool,
    pub unsynced_annotations: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StorageSummary {
    pub data_dir: String,
    pub total_bytes: u64,
    pub documents_bytes: u64,
    pub documents_count: usize,
    pub images_bytes: u64,
    pub images_count: usize,
    pub translations_bytes: u64,
    pub translations_count: usize,
    pub ai_cache_bytes: u64,
    pub ai_cache_count: usize,
    pub annotations_bytes: u64,
    pub annotations_count: usize,
    pub other_bytes: u64,
    pub papers: Vec<PaperStorage>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ClearResult {
    pub removed_files: usize,
    pub freed_bytes: u64,
    pub summary: StorageSummary,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FileKind {
    Doc,
    Translation,
    AiCache,
    Annotation,
    Other,
}

fn known_suffixes() -> (HashSet<String>, HashSet<String>) {
    let mut tr = HashSet::new();
    let mut ai = HashSet::new();
    tr.insert("style".to_string());
    // Downloaded again when it is needed.
    ai.insert("repo".to_string());
    for lang in Lang::ALL {
        tr.insert(translation_suffix(Mode::Plain, lang));
        tr.insert(translation_suffix(Mode::Easy, lang));
        ai.insert(summary_suffix(lang));
        ai.insert(roadmap_suffix(lang));
        ai.insert(guide_suffix(lang));
        ai.insert(code_suffix(lang));
        ai.insert(check_suffix(lang));
    }
    (tr, ai)
}

/// Splits `<id>.<suffix>.json` into `(id, kind)`.
fn classify_paper_file<'a>(
    file_name: &'a str,
    tr_suffixes: &HashSet<String>,
    ai_suffixes: &HashSet<String>,
) -> Option<(&'a str, FileKind)> {
    // The reader's Questions and Ideas are no paper, and nothing that is cleared away.
    if file_name.split('.').next() == Some(crate::research::HOME) {
        return None;
    }
    if let Some(id) = file_name.strip_suffix(".source.pdf") {
        return Some((id, FileKind::Doc));
    }
    let stem = file_name.strip_suffix(".json")?;
    if stem == "folders" {
        return None;
    }
    // Check two-segment suffixes first (`ja.easy`, `ja.summary`, `ko.roadmap`, etc.).
    let parts: Vec<&str> = stem.rsplitn(3, '.').collect();
    if parts.len() == 3 {
        let two = format!("{}.{}", parts[1], parts[0]);
        if tr_suffixes.contains(&two) {
            return Some((parts[2], FileKind::Translation));
        }
        if ai_suffixes.contains(&two) {
            return Some((parts[2], FileKind::AiCache));
        }
        // Written by the reader, so no cache.
        if parts[1] == "glossary" && Lang::from_code(parts[0]).is_some() {
            return Some((parts[2], FileKind::Annotation));
        }
    }
    let (id, suffix) = stem.rsplit_once('.')?;
    if id.is_empty() {
        return None;
    }
    let kind = match suffix {
        "doc" | "meta" | "pdfmap" | "align" | "areas" | "popups" | "zotero" => FileKind::Doc,
        "annotations" | "notes" => FileKind::Annotation,
        s if tr_suffixes.contains(s) => FileKind::Translation,
        s if ai_suffixes.contains(s) => FileKind::AiCache,
        _ => FileKind::Other,
    };
    Some((id, kind))
}

fn file_size(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

/// Measures embedded figure image bytes and count stored inside `<id>.doc.json`.
fn measure_doc_images(path: &Path) -> (u64, usize) {
    let Ok(bytes) = std::fs::read(path) else {
        return (0, 0);
    };
    let Ok(doc) = serde_json::from_slice::<Doc>(&bytes) else {
        return (0, 0);
    };
    let mut img_bytes = 0u64;
    let mut img_count = 0usize;
    for block in &doc.blocks {
        match block {
            Block::Figure { images, .. } => {
                for img in images {
                    if !img.is_empty() {
                        // Account for JSON quotes + comma overhead alongside the base64 payload.
                        img_bytes += (img.len() + 3) as u64;
                        img_count += 1;
                    }
                }
            }
            Block::Table { rows, .. } => {
                for row in rows {
                    for cell in row {
                        let mut rest = cell.as_str();
                        while let Some(start) = rest.find("⟦IMG:data:") {
                            let after = &rest[start + "⟦IMG:".len()..];
                            let Some(end) = after.find('⟧') else { break };
                            img_bytes += end as u64;
                            img_count += 1;
                            rest = &after[end + '⟧'.len_utf8()..];
                        }
                    }
                }
            }
            _ => {}
        }
    }
    (img_bytes.min(bytes.len() as u64), img_count)
}

pub fn inspect(library: &Library) -> StorageSummary {
    let papers_dir = library.root();
    let app_data = papers_dir.parent().unwrap_or(papers_dir);
    let (tr_suffixes, ai_suffixes) = known_suffixes();

    let metas: HashMap<String, Meta> = library
        .list()
        .into_iter()
        .map(|m| (m.id.clone(), m))
        .collect();

    #[derive(Default)]
    struct Acc {
        doc: u64,
        img: u64,
        img_count: usize,
        tr: u64,
        ai: u64,
        ann: u64,
    }
    let mut per_paper: HashMap<String, Acc> = HashMap::new();
    for id in metas.keys() {
        per_paper.entry(id.clone()).or_default();
    }

    let mut documents_bytes = 0u64;
    let mut documents_count = 0usize;
    let mut images_bytes = 0u64;
    let mut images_count = 0usize;
    let mut translations_bytes = 0u64;
    let mut translations_count = 0usize;
    let mut ai_cache_bytes = 0u64;
    let mut ai_cache_count = 0usize;
    let mut annotations_bytes = 0u64;
    let mut annotations_count = 0usize;
    let mut other_bytes = 0u64;

    if let Ok(entries) = std::fs::read_dir(papers_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let size = file_size(&path);
            let name = entry.file_name().to_string_lossy().into_owned();
            if let Some((id, kind)) = classify_paper_file(&name, &tr_suffixes, &ai_suffixes) {
                let acc = per_paper.entry(id.to_string()).or_default();
                match kind {
                    FileKind::Doc => {
                        if name.ends_with(".doc.json") {
                            let (ib, ic) = measure_doc_images(&path);
                            let text_bytes = size.saturating_sub(ib);
                            acc.doc += text_bytes;
                            acc.img += ib;
                            acc.img_count += ic;
                            documents_bytes += text_bytes;
                            images_bytes += ib;
                            images_count += ic;
                            documents_count += 1;
                        } else {
                            acc.doc += size;
                            documents_bytes += size;
                        }
                    }
                    FileKind::Translation => {
                        acc.tr += size;
                        translations_bytes += size;
                        if !name.ends_with(".style.json") {
                            translations_count += 1;
                        }
                    }
                    FileKind::AiCache => {
                        acc.ai += size;
                        ai_cache_bytes += size;
                        ai_cache_count += 1;
                    }
                    FileKind::Annotation => {
                        acc.ann += size;
                        annotations_bytes += size;
                        annotations_count += usize::from(name.ends_with(".annotations.json"));
                    }
                    FileKind::Other => {
                        other_bytes += size;
                    }
                }
            } else {
                other_bytes += size;
            }
        }
    }

    // Count top-level config files in app_data (excluding `papers/`).
    if app_data != papers_dir {
        if let Ok(entries) = std::fs::read_dir(app_data) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    other_bytes += file_size(&path);
                }
            }
        }
    }

    let mut papers: Vec<PaperStorage> = per_paper
        .into_iter()
        .filter_map(|(id, acc)| {
            let total = acc.doc + acc.img + acc.tr + acc.ai + acc.ann;
            let meta = metas.get(&id);
            // Of a paper that is gone: its notes may still be here, for when it is opened again.
            if meta.is_none() && total == acc.ann {
                return None;
            }
            let has_zotero_link = library.zotero_link(&id).is_some();
            let unsynced_annotations = if acc.ann > 0 {
                library
                    .annotations(&id)
                    .into_iter()
                    .filter(|a| a.sync_state != SyncState::Synced)
                    .count()
                    + crate::zotero::waiting_notes(library, &id)
            } else {
                0
            };
            Some(PaperStorage {
                title: meta.map(|m| m.title.clone()).unwrap_or_else(|| id.clone()),
                source: meta.map(|m| m.source.clone()).unwrap_or_default(),
                added_at: meta.map(|m| m.added_at).unwrap_or(0),
                id,
                total_bytes: total,
                doc_bytes: acc.doc,
                images_bytes: acc.img,
                images_count: acc.img_count,
                translations_bytes: acc.tr,
                ai_cache_bytes: acc.ai,
                annotations_bytes: acc.ann,
                has_zotero_link,
                unsynced_annotations,
            })
        })
        .collect();

    papers.sort_by(|a, b| {
        b.total_bytes
            .cmp(&a.total_bytes)
            .then_with(|| b.added_at.cmp(&a.added_at))
    });

    let total_bytes = documents_bytes
        + images_bytes
        + translations_bytes
        + ai_cache_bytes
        + annotations_bytes
        + other_bytes;

    StorageSummary {
        data_dir: app_data.display().to_string(),
        total_bytes,
        documents_bytes,
        documents_count,
        images_bytes,
        images_count,
        translations_bytes,
        translations_count,
        ai_cache_bytes,
        ai_cache_count,
        annotations_bytes,
        annotations_count,
        other_bytes,
        papers,
    }
}

fn remove_matching(
    library: &Library,
    predicate: impl Fn(&str, FileKind) -> bool,
) -> (usize, u64) {
    let papers_dir = library.root();
    let (tr_suffixes, ai_suffixes) = known_suffixes();
    let mut removed_files = 0usize;
    let mut freed_bytes = 0u64;

    if let Ok(entries) = std::fs::read_dir(papers_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if let Some((id, kind)) = classify_paper_file(&name, &tr_suffixes, &ai_suffixes) {
                if predicate(id, kind) {
                    let size = file_size(&path);
                    if std::fs::remove_file(&path).is_ok() {
                        removed_files += 1;
                        freed_bytes += size;
                    }
                }
            }
        }
    }
    (removed_files, freed_bytes)
}

/// Strips embedded figure images from `*.doc.json` files while preserving all text, captions,
/// translations, and annotations.
pub fn clear_images(library: &Library, paper_id: Option<&str>) -> ClearResult {
    let papers_dir = library.root();
    let mut removed_images = 0usize;
    let mut freed_bytes = 0u64;

    if let Ok(entries) = std::fs::read_dir(papers_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(id) = name.strip_suffix(".doc.json") else {
                continue;
            };
            if paper_id.is_some_and(|p| p != id) {
                continue;
            }
            let before_size = file_size(&path);
            let Ok(bytes) = std::fs::read(&path) else {
                continue;
            };
            let Ok(mut doc) = serde_json::from_slice::<Doc>(&bytes) else {
                continue;
            };
            doc.pictures = false;
            let mut stripped = 0usize;
            for block in &mut doc.blocks {
                match block {
                    Block::Figure { images, .. } => {
                        if !images.is_empty() {
                            stripped += images.len();
                            images.clear();
                        }
                    }
                    Block::Table { rows, .. } => {
                        for row in rows.iter_mut() {
                            for cell in row.iter_mut() {
                                if !cell.contains("⟦IMG:data:") {
                                    continue;
                                }
                                let mut out = String::with_capacity(cell.len());
                                let mut rest = cell.as_str();
                                while let Some(start) = rest.find("⟦IMG:") {
                                    out.push_str(&rest[..start]);
                                    let after = &rest[start + "⟦IMG:".len()..];
                                    let Some(end) = after.find('⟧') else {
                                        out.push_str(&rest[start..]);
                                        rest = "";
                                        break;
                                    };
                                    let payload = &after[..end];
                                    if payload.starts_with("data:") {
                                        stripped += 1;
                                        out.push_str("⟦IMG:⟧");
                                    } else {
                                        out.push_str("⟦IMG:");
                                        out.push_str(payload);
                                        out.push('⟧');
                                    }
                                    rest = &after[end + '⟧'.len_utf8()..];
                                }
                                out.push_str(rest);
                                *cell = out;
                            }
                        }
                    }
                    _ => {}
                }
            }
            if stripped == 0 {
                continue;
            }
            let Ok(new_bytes) = serde_json::to_vec(&doc) else {
                continue;
            };
            let tmp = path.with_extension("tmp");
            if std::fs::write(&tmp, &new_bytes)
                .and_then(|_| std::fs::rename(&tmp, &path))
                .is_ok()
            {
                removed_images += stripped;
                freed_bytes += before_size.saturating_sub(new_bytes.len() as u64);
            }
        }
    }

    ClearResult {
        removed_files: removed_images,
        freed_bytes,
        summary: inspect(library),
    }
}

/// Strips lightweight inline Markdown wrappers and collapses whitespace so two versions of the
/// same unit (e.g. before/after HTML formatting preservation) still match for translation remapping.
fn normalize_unit_key(sentences: &[String]) -> String {
    let joined = sentences.join(" ");
    let mut out = String::with_capacity(joined.len());
    let mut prev_space = true;
    for ch in joined.chars() {
        if matches!(ch, '*' | '`') {
            continue;
        }
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        }
    }
    out.trim().to_string()
}

/// The indexes of the math placeholders in `s`, in order.
fn math_marks(s: &str) -> Vec<usize> {
    s.split("⟦M").skip(1).filter_map(|p| p.split_once('⟧')?.0.parse().ok()).collect()
}

/// [`normalize_unit_key`] with each formula itself in place of its number, which is another one
/// whenever a formula before it comes or goes.
fn unit_key(sentences: &[String], math: &[String]) -> String {
    let mut text = sentences.join(" ");
    for n in math_marks(&text) {
        if let Some(tex) = math.get(n) {
            let tex: String = tex.chars().map(|c| crate::layout::drawable(c).unwrap_or_else(|| c.to_string())).collect();
            text = text.replacen(&format!("⟦M{n}⟧"), &format!("${}$", tex.replace("{}", "")), 1);
        }
    }
    normalize_unit_key(&[text])
}

/// A translated sentence with the formula numbers of `new` in place of those of `old`; the two
/// say the same.
fn renumber(translated: &str, old: &str, new: &str) -> String {
    let to: HashMap<usize, usize> = math_marks(old).into_iter().zip(math_marks(new)).collect();
    let mut parts = translated.split("⟦M");
    let mut out = parts.next().unwrap_or_default().to_string();
    for p in parts {
        out.push_str("⟦M");
        match p.split_once('⟧').and_then(|(n, rest)| Some((to.get(&n.parse().ok()?)?, rest))) {
            Some((n, rest)) => out.push_str(&format!("{n}⟧{rest}")),
            None => out.push_str(p),
        }
    }
    out
}

/// Fetches a fresh parsed [`Doc`] for `id` from the richest available source (arXiv HTML with
/// figures & inline formatting → arXiv PDF → Zotero storage/WebDAV/Cloud PDF → cached local PDF).
fn fetch_fresh_source_doc(
    library: &Library,
    zotero_store: &crate::zotero::Store,
    id: &str,
    existing: &Doc,
) -> Option<Doc> {
    let arxiv_id = id
        .strip_prefix("arxiv-")
        .map(|s| s.replace('_', "/"))
        .or_else(|| crate::arxiv::parse_id(&existing.source))
        .or_else(|| crate::arxiv::find_id_in_text(&existing.source));

    let has_images = |d: &Doc| {
        d.blocks.iter().any(|b| match b {
            Block::Figure { images, .. } => !images.is_empty(),
            Block::Table { rows, .. } => rows
                .iter()
                .any(|r| r.iter().any(|c| c.contains("⟦IMG:data:") || c.contains("⟦IMG:http"))),
            _ => false,
        })
    };

    let mut fresh: Option<Doc> = None;
    if let Some(ref aid) = arxiv_id {
        fresh = crate::arxiv::fetch_html_only(aid).or_else(|| crate::arxiv::fetch(aid).ok());
        // If arXiv HTML still has any empty figure or dropped `\bibliography` (e.g., arXiv PDF
        // download failed or timed out), repair them using the already-available local/Zotero PDF.
        if let Some(ref mut d) = fresh {
            let needs_fig_repair = d.blocks.iter().any(|b| {
                matches!(
                    b,
                    Block::Figure {
                        images,
                        caption: Some(_),
                    } if images.is_empty()
                )
            });
            let needs_ref_repair = !crate::arxiv::has_references_section(d)
                && crate::arxiv::has_unresolved_bibtex_cites(d);
            if needs_fig_repair || needs_ref_repair {
                if let Ok(pdf_bytes) =
                    crate::zotero::resolve_pdf_bytes_for_doc(library, zotero_store, id)
                {
                    if needs_fig_repair {
                        crate::arxiv::repair_missing_figures_from_pdf(d, &pdf_bytes);
                    }
                    if needs_ref_repair {
                        crate::arxiv::repair_missing_references_from_pdf(d, &pdf_bytes);
                    }
                }
            }
        }
    }
    if fresh.as_ref().is_none_or(|d| !has_images(d)) {
        if let Some(link) = library.zotero_link(id) {
            if let Ok(pdf_doc) = crate::zotero::fetch_pdf_doc_for_link(zotero_store, &link) {
                if fresh.is_none() || has_images(&pdf_doc) {
                    fresh = Some(pdf_doc);
                }
            }
        }
    }
    if fresh.is_none() {
        if let Ok(pdf_bytes) = crate::zotero::resolve_pdf_bytes_for_doc(library, zotero_store, id) {
            if let Ok(builder) = crate::pdf::parse(&pdf_bytes) {
                let mut doc = builder.finish(id.to_string(), &existing.source);
                if doc.title.trim().is_empty() {
                    doc.title = existing.title.clone();
                }
                fresh = Some(doc);
            }
        }
    }
    fresh
}

/// What tells a figure or table apart in two readings of a paper: its caption, without the numbers its
/// formulas have there.
fn caption_key(caption: &Option<crate::model::Unit>) -> String {
    let text = caption.as_ref().map(|c| c.sentences.join(" ")).unwrap_or_default();
    let mut out = String::with_capacity(text.len());
    let mut rest = text.as_str();
    while let Some(at) = rest.find('⟦') {
        out.push_str(&rest[..at]);
        rest = rest[at..].find('⟧').map_or("", |end| &rest[at + end + '⟧'.len_utf8()..]);
    }
    out.push_str(rest);
    out.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// "figure3" of "Figure 3: …", "algorithm1" of "**Algorithm 1** …": holds when the authors reworded a caption.
fn caption_label(caption: &Option<crate::model::Unit>) -> Option<String> {
    let first = caption.as_ref()?.sentences.first()?.to_lowercase();
    let mut words = first.split(|c: char| !c.is_alphanumeric() && c != '.').map(|w| w.trim_matches('.')).filter(|w| !w.is_empty());
    let (kind, number) = (words.next()?, words.next()?);
    let kind = if kind == "fig" { "figure" } else { kind };
    (["figure", "table", "algorithm", "listing"].contains(&kind) && number.chars().any(|c| c.is_ascii_digit())).then(|| format!("{kind}{number}"))
}

/// Which of `theirs` each of `ours` is, both in reading order. Nothing for one that can't be told for sure.
fn same_captions(ours: &[&Option<crate::model::Unit>], theirs: &[&Option<crate::model::Unit>]) -> Vec<Option<usize>> {
    let places = |keys: &[Option<String>]| {
        let mut at: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, k) in keys.iter().enumerate() {
            if let Some(k) = k {
                at.entry(k.clone()).or_default().push(i);
            }
        }
        at
    };
    let mut out = vec![None; ours.len()];
    let key = |c: &&Option<crate::model::Unit>| Some(caption_key(c));
    let to = places(&theirs.iter().map(key).collect::<Vec<_>>());
    // Several without a caption, or with the same one, go by their order if there are as many of them.
    for (k, from) in places(&ours.iter().map(key).collect::<Vec<_>>()) {
        if let Some(to) = to.get(&k).filter(|to| to.len() == from.len()) {
            for (i, j) in from.iter().zip(to) {
                out[*i] = Some(*j);
            }
        }
    }
    let label = |c: &&Option<crate::model::Unit>| caption_label(c);
    let to = places(&theirs.iter().map(label).collect::<Vec<_>>());
    for (k, from) in places(&ours.iter().map(label).collect::<Vec<_>>()) {
        if let (&[i], Some(&[j])) = (from.as_slice(), to.get(&k).map(Vec::as_slice)) {
            if out[i].is_none() && !out.contains(&Some(j)) {
                out[i] = Some(j);
            }
        }
    }
    out
}

/// Puts the pictures of `source`, a fresh reading of the same paper, back into `doc`, each with the
/// figure or table that has its caption; returns how many changed. Only the paper's web page
/// ([`Doc::pictures`]) also corrects pictures that are there; any other source fills the empty places.
fn splice_images(doc: &mut Doc, source: &Doc) -> usize {
    type Rows = Vec<Vec<String>>;
    fn figures(d: &Doc) -> Vec<(&Option<crate::model::Unit>, &Vec<String>)> {
        d.blocks.iter().filter_map(|b| if let Block::Figure { images, caption } = b { Some((caption, images)) } else { None }).collect()
    }
    fn tables(d: &Doc) -> Vec<(&Option<crate::model::Unit>, &Rows)> {
        d.blocks.iter().filter_map(|b| if let Block::Table { rows, caption } = b { Some((caption, rows)) } else { None }).collect()
    }
    let any = |rows: &Rows, what: &[&str]| rows.iter().flatten().any(|c| what.iter().any(|w| c.contains(w)));

    let (ours, theirs) = (figures(doc), figures(source));
    let same = same_captions(&ours.iter().map(|f| f.0).collect::<Vec<_>>(), &theirs.iter().map(|f| f.0).collect::<Vec<_>>());
    let new_figures: Vec<Option<Vec<String>>> = ours
        .iter()
        .zip(same)
        .map(|((_, now), at)| {
            let right = at.map(|j| theirs[j].1);
            if right.is_some_and(|r| r == *now) {
                return None;
            }
            if let Some(r) = right.filter(|r| !r.is_empty() && (now.is_empty() || source.pictures)) {
                return Some(r.clone());
            }
            if !source.pictures {
                return None;
            }
            let of_another = theirs.iter().enumerate().any(|(j, (_, t))| Some(j) != at && now.iter().any(|s| t.contains(s)));
            (!right.is_some_and(|r| !r.is_empty()) && of_another).then(Vec::new)
        })
        .collect();

    let (ours, theirs) = (tables(doc), tables(source));
    let same = same_captions(&ours.iter().map(|t| t.0).collect::<Vec<_>>(), &theirs.iter().map(|t| t.0).collect::<Vec<_>>());
    let new_tables: Vec<Option<Rows>> = ours
        .iter()
        .zip(same)
        .map(|((_, now), at)| {
            let right = theirs[at?].1;
            (any(now, &["⟦IMG:⟧"]) && any(right, &["⟦IMG:data:", "⟦IMG:http"])).then(|| right.clone())
        })
        .collect();

    let changed = new_figures.iter().flatten().count() + new_tables.iter().flatten().count();
    let (mut new_figures, mut new_tables) = (new_figures.into_iter(), new_tables.into_iter());
    for block in &mut doc.blocks {
        match block {
            Block::Figure { images, .. } => {
                if let Some(Some(new)) = new_figures.next() {
                    *images = new;
                }
            }
            Block::Table { rows, .. } => {
                if let Some(Some(new)) = new_tables.next() {
                    *rows = new;
                }
            }
            _ => {}
        }
    }
    changed
}

/// Re-fetches figure images for a paper whose embedded figures were cleared or partially missed, or
/// were never checked against its web page (see [`Doc::pictures`]), splicing them back into the
/// existing document without disturbing unit IDs or translations.
pub fn restore_images(
    library: &Library,
    zotero_store: &crate::zotero::Store,
    id: &str,
) -> Result<Option<Doc>, String> {
    let mut doc = library.doc(id)?.as_ref().clone();
    let has_empty_fig = doc.blocks.iter().any(|b| match b {
        Block::Figure { images, .. } => images.is_empty(),
        Block::Table { rows, .. } => rows.iter().any(|r| r.iter().any(|c| c.contains("⟦IMG:⟧"))),
        _ => false,
    });
    let unchecked = doc.reader == 0 && !doc.pictures && crate::arxiv::parse_id(&doc.source).is_some();
    if !has_empty_fig && !unchecked {
        return Ok(None);
    }

    let source_doc = if has_empty_fig {
        fetch_fresh_source_doc(library, zotero_store, id, &doc)
    } else {
        // Only the web page can tell whether the pictures there are right. A later version may have none.
        crate::arxiv::parse_id(&doc.source).and_then(|aid| {
            crate::arxiv::fetch_html_only(&aid)
                .or_else(|| (!aid.contains('v')).then(|| crate::arxiv::fetch_html_only(&format!("{aid}v1")))?)
        })
    };
    let Some(source_doc) = source_doc else {
        return Ok(None);
    };

    let restored = splice_images(&mut doc, &source_doc);
    let checked = unchecked && source_doc.pictures;
    doc.pictures |= checked;
    if restored == 0 && !checked {
        return Ok(None);
    }

    library.save(&doc)?;
    Ok(Some(doc))
}

type Place = (u32, usize);

/// Where the sentences of `old` are in `new`, for marks that point at a sentence. A sentence that was
/// split or joined differently goes to the one that holds most of its text.
fn moved_sentences(old: &Doc, new: &Doc) -> HashMap<Place, Place> {
    let key = |s: &str| -> String {
        // Not the numbers of formulas, which are others in a new reading.
        let mut math = false;
        s.chars()
            .filter(|c| {
                math = (math || *c == '⟦') && *c != '⟧';
                !math && c.is_alphanumeric()
            })
            .flat_map(char::to_lowercase)
            .collect()
    };
    let list = |d: &Doc| -> Vec<(Place, String)> {
        d.units()
            .iter()
            .flat_map(|u| u.sentences.iter().enumerate().map(|(i, s)| ((u.id, i), key(s))))
            .filter(|(_, k)| !k.is_empty())
            .collect()
    };
    let (from, to) = (list(old), list(new));
    let mut exact: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, (_, k)) in to.iter().enumerate() {
        exact.entry(k).or_default().push(i);
    }
    let mut out = HashMap::with_capacity(from.len());
    let mut at = 0usize;
    for (place, k) in &from {
        // Of equal sentences ("Results."), the first one after the last that was found.
        let hit = exact.get(k.as_str()).map(|v| *v.iter().find(|i| **i >= at).unwrap_or(&v[0]));
        let hit = hit.or_else(|| {
            (k.len() >= 24).then(|| {
                let near = |r: std::ops::Range<usize>| {
                    r.into_iter().find(|i| {
                        let t = &to[*i].1;
                        t.contains(k.as_str()) || (t.len() >= 24 && t.len() * 2 >= k.len() && k.contains(t.as_str()))
                    })
                };
                near(at..to.len()).or_else(|| near(0..at.min(to.len())))
            })?
        });
        if let Some(i) = hit {
            out.insert(*place, to[i].0);
            at = i;
        }
    }
    out
}

/// Points marks at the same sentences in the paper's new text. A mark whose sentence is gone
/// loses its pointer and is placed by its own words, like one that came from Zotero.
pub(crate) fn point_marks(marks: &mut [crate::annotations::Annotation], old: &Doc, new: &Doc) {
    if marks.iter().all(|a| a.anchor.is_none()) {
        return;
    }
    let moved = moved_sentences(old, new);
    for a in marks {
        let Some(anchor) = a.anchor.as_mut() else { continue };
        match moved.get(&(anchor.unit_id, anchor.sentence_index)) {
            Some((unit, sentence)) => {
                anchor.unit_id = *unit;
                anchor.sentence_index = *sentence;
            }
            None => a.anchor = None,
        }
    }
}

fn move_marks(library: &Library, id: &str, old: &Doc, new: &Doc) {
    if library.annotations(id).iter().any(|a| a.anchor.is_some()) {
        let _ = library.update_annotations(id, |all| point_marks(all, old, new));
    }
}

/// Re-parses the paper's full structure, figures, math, and HTML formatting from source while
/// preserving existing translations across all languages/modes by remapping matching units.
pub fn reload_components(
    library: &Library,
    zotero_store: &crate::zotero::Store,
    id: &str,
) -> Result<Doc, String> {
    let old_doc = library.doc(id)?;
    let new_doc = fetch_fresh_source_doc(library, zotero_store, id, &old_doc)
        .ok_or_else(|| "Couldn't reload paper components from source".to_string())?;
    replace_text(library, id, &old_doc, new_doc)
}

/// Whether the paper has a translation in any language or style.
fn translated(library: &Library, id: &str) -> bool {
    Lang::ALL
        .iter()
        .any(|l| [Mode::Plain, Mode::Easy].iter().any(|m| !library.translations(id, *m, *l).is_empty()))
}

/// Makes a paper again that an older version of the app read from its PDF, if nothing was translated
/// yet. `idle` says that no translation is being made; it is asked again right before saving.
pub fn renew_pdf_text(
    library: &Library,
    zotero_store: &crate::zotero::Store,
    id: &str,
    idle: impl Fn() -> bool,
) -> Result<Option<Doc>, String> {
    let old_doc = library.doc(id)?;
    if old_doc.reader >= crate::pdf::READER || translated(library, id) || !idle() {
        return Ok(None);
    }
    let Some(new_doc) = fetch_fresh_source_doc(library, zotero_store, id, &old_doc) else {
        return Ok(None);
    };
    if translated(library, id) || !idle() {
        return Ok(None);
    }
    replace_text(library, id, &old_doc, new_doc).map(Some)
}

/// A PDF doesn't know the paper's name as well as Zotero or the reader does.
fn keep_name(old: &Doc, new: &mut Doc) {
    if new.title.trim().is_empty() || (new.reader > 0 && !old.title.trim().is_empty()) {
        new.title = old.title.clone();
    }
    if new.source.trim().is_empty() || new.source == crate::zotero::RESTORED {
        new.source = old.source.clone();
    }
}

/// The translations of `old` that still fit in `new`, by the units they belong to there.
pub(crate) fn fitting(old: &Doc, new: &Doc, old_tr: &HashMap<u32, Vec<String>>) -> HashMap<u32, Vec<String>> {
    // Build lookup from normalized plain unit text + sentence count -> old unit ID.
    let old_units = old.units();
    let mut old_by_norm: HashMap<(String, usize), Vec<u32>> = HashMap::new();
    let mut by_sentence: HashMap<String, Place> = HashMap::new();
    for u in &old_units {
        old_by_norm.entry((unit_key(&u.sentences, &old.math), u.sentences.len())).or_default().push(u.id);
        for (i, s) in u.sentences.iter().enumerate() {
            by_sentence.entry(unit_key(std::slice::from_ref(s), &old.math)).or_insert((u.id, i));
        }
    }
    let sentences: HashMap<u32, &[String]> = old_units.iter().map(|u| (u.id, u.sentences.as_slice())).collect();
    // The translation of old unit `id`, for a new unit that says the same.
    let carried = |id: u32, tr: &[String], new: &[String]| -> Vec<String> {
        let old = sentences.get(&id).copied().unwrap_or_default();
        tr.iter().zip(old).zip(new).map(|((t, o), n)| renumber(t, o, n)).collect()
    };
    let mut used_ids: HashMap<(String, usize), usize> = HashMap::new();
    let mut new_tr: HashMap<u32, Vec<String>> = HashMap::with_capacity(old_tr.len());
    for u in &new.units() {
        let len = u.sentences.len();
        let key = (unit_key(&u.sentences, &new.math), len);
        if let Some(prev_ids) = old_by_norm.get(&key) {
            // Of equal units, the first goes to the first.
            let cursor = used_ids.entry(key).or_insert(0);
            let old_id = prev_ids.get(*cursor).copied().unwrap_or(prev_ids[0]);
            *cursor += 1;
            if let Some(sents) = old_tr.get(&old_id).filter(|s| s.len() == len) {
                new_tr.insert(u.id, carried(old_id, sents, &u.sentences));
                continue;
            }
        }
        // The paragraph is put together differently now: its sentences may still all be there.
        let known: Option<Vec<String>> = u
            .sentences
            .iter()
            .map(|s| {
                let (id, i) = by_sentence.get(&unit_key(std::slice::from_ref(s), &new.math))?;
                Some(renumber(old_tr.get(id)?.get(*i)?, sentences.get(id)?.get(*i)?, s))
            })
            .collect();
        if let Some(sents) = known.filter(|s| !s.is_empty()) {
            new_tr.insert(u.id, sents);
        }
    }
    new_tr
}

/// Saves `new_doc` in place of `old_doc`, keeping the translations and marks that still fit.
pub(crate) fn replace_text(library: &Library, id: &str, old_doc: &Doc, mut new_doc: Doc) -> Result<Doc, String> {
    new_doc.id = old_doc.id.clone();
    keep_name(old_doc, &mut new_doc);
    for lang in Lang::ALL {
        for mode in [Mode::Plain, Mode::Easy] {
            let old_tr = library.translations(id, mode, lang);
            if !old_tr.is_empty() {
                let _ = library.set_translations(id, mode, lang, &fitting(old_doc, &new_doc, &old_tr));
            }
        }
    }
    library.save(&new_doc)?;
    move_marks(library, id, old_doc, &new_doc);
    Ok(new_doc)
}

/// Saves a paper that was fetched or read. If it is here already, its translations and marks go along to
/// the same sentences, as the text may be another one now.
pub(crate) fn save_read(library: &Library, doc: &Doc) -> Result<Meta, String> {
    match library.doc(&doc.id) {
        Ok(old) => {
            // Its PDF alone is less than what is here.
            if !crate::zotero::is_unread(doc) || crate::zotero::is_unread(&old) {
                replace_text(library, &doc.id, &old, doc.clone())?;
            }
            library.meta(&doc.id).ok_or_else(|| "Couldn't find the paper".to_string())
        }
        Err(_) => library.save(doc),
    }
}

/// Re-downloads the original paper completely fresh from its source (arXiv HTML/PDF or Zotero PDF),
/// clearing stale cached translations and AI cache for this paper while preserving all user
/// annotations, child notes, glossary entries, and Zotero links.
pub fn refetch_source(
    library: &Library,
    zotero_store: &crate::zotero::Store,
    id: &str,
) -> Result<Doc, String> {
    let old_doc = library.doc(id)?;
    let mut new_doc = fetch_fresh_source_doc(library, zotero_store, id, &old_doc)
        .ok_or_else(|| "Couldn't re-fetch the original paper from source".to_string())?;

    new_doc.id = old_doc.id.clone();
    keep_name(&old_doc, &mut new_doc);

    // Clear stale translations and AI summaries so they match the freshly parsed unit IDs/text,
    // while keeping annotations, child notes, glossary, and Zotero link files intact.
    let _ = clear_translations(library, Some(id));
    let _ = clear_ai_cache(library, Some(id));
    library.save(&new_doc)?;
    move_marks(library, id, &old_doc, &new_doc);
    Ok(new_doc)
}

pub fn clear_ai_cache(library: &Library, paper_id: Option<&str>) -> ClearResult {
    let (removed_files, freed_bytes) = remove_matching(library, |id, kind| {
        kind == FileKind::AiCache && paper_id.is_none_or(|p| p == id)
    });
    ClearResult {
        removed_files,
        freed_bytes,
        summary: inspect(library),
    }
}

pub fn clear_translations(library: &Library, paper_id: Option<&str>) -> ClearResult {
    let (removed_files, freed_bytes) = remove_matching(library, |id, kind| {
        kind == FileKind::Translation && paper_id.is_none_or(|p| p == id)
    });
    ClearResult {
        removed_files,
        freed_bytes,
        summary: inspect(library),
    }
}

/// Removes all cached papers (optionally skipping papers that still have unsynced local notes).
pub fn clear_all_papers(library: &Library, keep_unsynced_notes: bool) -> ClearResult {
    let before = inspect(library);
    let mut removed_files = 0usize;
    let mut freed_bytes = 0u64;
    for paper in &before.papers {
        if keep_unsynced_notes && paper.unsynced_annotations > 0 {
            continue;
        }
        let (n, bytes) = remove_matching(library, |id, _| id == paper.id);
        let _ = library.remove(&paper.id);
        removed_files += n;
        freed_bytes += bytes;
    }
    ClearResult {
        removed_files,
        freed_bytes,
        summary: inspect(library),
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FullTextHit {
    pub doc_id: String,
    pub title: String,
    /// `"title" | "original" | "translation" | "annotation" | "note"`
    pub kind: String,
    pub snippet: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sentence_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ann_id: Option<String>,
    pub score: u32,
}

fn make_snippet(text: &str, needle: &str, max_chars: usize) -> String {
    let lower = text.to_lowercase();
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return text.trim().to_string();
    }
    let byte_pos = lower.find(needle).unwrap_or(0);
    let char_pos = text[..byte_pos.min(text.len())].chars().count();
    let half = max_chars / 2;
    let start = char_pos.saturating_sub(half);
    let end = (start + max_chars).min(chars.len());
    let mut s: String = chars[start..end].iter().collect();
    s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if start > 0 {
        s = format!("…{s}");
    }
    if end < chars.len() {
        s.push('…');
    }
    s
}

fn match_score(haystack: &str, q_lower: &str, tokens: &[String]) -> u32 {
    if haystack.is_empty() {
        return 0;
    }
    let lower = haystack.to_lowercase();
    if lower.contains(q_lower) {
        return 100;
    }
    if tokens.len() > 1 && tokens.iter().all(|t| lower.contains(t.as_str())) {
        return 70;
    }
    0
}

/// Full-text search across every downloaded paper's title, English body, translations,
/// highlights/annotations, and Markdown child notes.
pub fn search_fulltext(
    library: &Library,
    query: &str,
    lang: Lang,
    limit: usize,
) -> Vec<FullTextHit> {
    let q_clean = query.trim();
    if q_clean.chars().count() < 2 {
        return Vec::new();
    }
    let q_lower = q_clean.to_lowercase();
    let tokens: Vec<String> = q_lower
        .split_whitespace()
        .filter(|t| t.chars().count() >= 2)
        .map(String::from)
        .collect();
    let cap = limit.clamp(5, 80);
    let mut hits: Vec<FullTextHit> = Vec::new();

    for meta in library.list() {
        let mut per_doc = 0usize;
        let max_per_doc = 3usize;

        let t_score = match_score(&meta.title, &q_lower, &tokens);
        if t_score > 0 {
            hits.push(FullTextHit {
                doc_id: meta.id.clone(),
                title: meta.title.clone(),
                kind: "title".into(),
                snippet: meta.title.clone(),
                sentence_key: None,
                ann_id: None,
                score: t_score + 40,
            });
            per_doc += 1;
        }

        // 1. Search highlights & annotation comments (highest personal recall value).
        for ann in library.annotations(&meta.id) {
            if per_doc >= max_per_doc {
                break;
            }
            let combined = if ann.comment.is_empty() {
                ann.text.clone()
            } else {
                format!("{} — {}", ann.comment, ann.text)
            };
            let sc = match_score(&combined, &q_lower, &tokens);
            if sc > 0 {
                let first_tok = tokens.first().map(String::as_str).unwrap_or(&q_lower);
                hits.push(FullTextHit {
                    doc_id: meta.id.clone(),
                    title: meta.title.clone(),
                    kind: "annotation".into(),
                    snippet: make_snippet(&combined, first_tok, 150),
                    sentence_key: ann
                        .anchor
                        .as_ref()
                        .map(|a| format!("{}:{}", a.unit_id, a.sentence_index)),
                    ann_id: Some(ann.id),
                    score: sc + 30,
                });
                per_doc += 1;
            }
        }

        // 2. Search rich Markdown child notes.
        for note in crate::zotero::load_local_notes(library, &meta.id) {
            if per_doc >= max_per_doc {
                break;
            }
            let text = crate::zotero::without_pictures(&note.markdown);
            let sc = match_score(&text, &q_lower, &tokens);
            if sc > 0 {
                let first_tok = tokens.first().map(String::as_str).unwrap_or(&q_lower);
                hits.push(FullTextHit {
                    doc_id: meta.id.clone(),
                    title: meta.title.clone(),
                    kind: "note".into(),
                    snippet: make_snippet(&text, first_tok, 150),
                    sentence_key: None,
                    ann_id: None,
                    score: sc + 25,
                });
                per_doc += 1;
            }
        }

        // 3. Search translations in current language (plain + easy).
        if per_doc < max_per_doc {
            let mut tr_map = library.translations(&meta.id, Mode::Plain, lang);
            if tr_map.is_empty() {
                tr_map = library.translations(&meta.id, Mode::Easy, lang);
            }
            let mut tr_ids: Vec<u32> = tr_map.keys().copied().collect();
            tr_ids.sort_unstable();
            'tr_loop: for uid in tr_ids {
                if let Some(sents) = tr_map.get(&uid) {
                    for (si, sent) in sents.iter().enumerate() {
                        let sc = match_score(sent, &q_lower, &tokens);
                        if sc > 0 {
                            let first_tok = tokens.first().map(String::as_str).unwrap_or(&q_lower);
                            hits.push(FullTextHit {
                                doc_id: meta.id.clone(),
                                title: meta.title.clone(),
                                kind: "translation".into(),
                                snippet: make_snippet(sent, first_tok, 150),
                                sentence_key: Some(format!("{uid}:{si}")),
                                ann_id: None,
                                score: sc + 15,
                            });
                            per_doc += 1;
                            if per_doc >= max_per_doc {
                                break 'tr_loop;
                            }
                        }
                    }
                }
            }
        }

        // 4. Search original English paper text.
        if per_doc < max_per_doc {
            if let Ok(doc) = library.doc(&meta.id) {
                'doc_loop: for u in doc.units() {
                    for (si, sent) in u.sentences.iter().enumerate() {
                        let sc = match_score(sent, &q_lower, &tokens);
                        if sc > 0 {
                            let first_tok = tokens.first().map(String::as_str).unwrap_or(&q_lower);
                            hits.push(FullTextHit {
                                doc_id: meta.id.clone(),
                                title: meta.title.clone(),
                                kind: "original".into(),
                                snippet: make_snippet(sent, first_tok, 150),
                                sentence_key: Some(format!("{}:{si}", u.id)),
                                ann_id: None,
                                score: sc + 10,
                            });
                            per_doc += 1;
                            if per_doc >= max_per_doc {
                                break 'doc_loop;
                            }
                        }
                    }
                }
            }
        }
    }

    hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.title.cmp(&b.title)));
    hits.truncate(cap);
    hits
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Block, Doc, Unit};

    #[test]
    fn inspects_and_clears_cache_categories_safely() {
        let dir = std::env::temp_dir().join(format!("openpaper-storage-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let lib = Library::open(dir.join("papers")).unwrap();
        let doc = Doc {
            id: "arxiv-1706.03762".into(),
            title: "Attention Is All You Need".into(),
            source: "arXiv".into(),
            blocks: vec![
                Block::Para {
                    unit: Unit {
                        id: 1,
                        sentences: vec!["Hello world.".into()],
                    },
                },
                Block::Figure {
                    images: vec![format!("data:image/png;base64,{}", "A".repeat(4096))],
                    caption: None,
                },
            ],
            math: vec![],
            anchors: Default::default(),
            reader: 0,
            pictures: false,
        };
        lib.save(&doc).unwrap();
        lib.add_translations(
            &doc.id,
            Mode::Plain,
            Lang::Ko,
            &[Unit {
                id: 1,
                sentences: vec!["안녕 세상.".into()],
            }],
        )
        .unwrap();
        lib.set_summary(&doc.id, Lang::Ko, "요약 내용입니다.").unwrap();

        let s1 = inspect(&lib);
        assert_eq!(s1.documents_count, 1);
        assert_eq!(s1.images_count, 1);
        assert!(s1.images_bytes >= 4096);
        assert_eq!(s1.translations_count, 1);
        assert_eq!(s1.ai_cache_count, 1);
        assert!(s1.documents_bytes > 0);
        assert!(s1.translations_bytes > 0);
        assert!(s1.ai_cache_bytes > 0);
        assert_eq!(s1.papers.len(), 1);

        let cleared_imgs = clear_images(&lib, None);
        assert_eq!(cleared_imgs.removed_files, 1);
        assert!(cleared_imgs.freed_bytes >= 4000);
        assert_eq!(cleared_imgs.summary.images_count, 0);
        assert_eq!(cleared_imgs.summary.images_bytes, 0);
        assert_eq!(cleared_imgs.summary.documents_count, 1);
        assert_eq!(cleared_imgs.summary.translations_count, 1);

        let cleared_ai = clear_ai_cache(&lib, None);
        assert_eq!(cleared_ai.removed_files, 1);
        assert_eq!(cleared_ai.summary.ai_cache_count, 0);
        assert_eq!(cleared_ai.summary.translations_count, 1);

        let cleared_tr = clear_translations(&lib, Some(&doc.id));
        assert!(cleared_tr.removed_files >= 1);
        assert_eq!(cleared_tr.summary.translations_count, 0);
        assert_eq!(cleared_tr.summary.documents_count, 1);

        let cleared_all = clear_all_papers(&lib, true);
        assert!(cleared_all.freed_bytes > 0);
        assert_eq!(cleared_all.summary.papers.len(), 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clearing_papers_keeps_what_is_only_here() {
        let dir = std::env::temp_dir().join(format!("openpaper-keep-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let lib = Library::open(dir.join("papers")).unwrap();
        let paper = |id: &str| Doc {
            id: id.into(),
            title: "T".into(),
            source: "x".into(),
            blocks: vec![Block::Para { unit: Unit { id: 1, sentences: vec!["Hello.".into()] } }],
            math: vec![],
            anchors: Default::default(),
            reader: 0,
            pictures: false,
        };
        let note = |id: &str, state: &str| {
            let json = format!(r#"[{{"id":"n","markdown":"mine","dateModified":"2026-12-29","syncState":"{state}"}}]"#);
            std::fs::write(lib.root().join(format!("{id}.notes.json")), json).unwrap();
        };
        let word = crate::translate::GlossaryEntry { term: "layer".into(), translation: "층".into() };
        for (id, state) in [("arxiv-1", "local"), ("zotero-aaaa1111", "synced")] {
            lib.save(&paper(id)).unwrap();
            note(id, state);
            lib.set_glossary(id, Lang::Ko, &[word.clone()]).unwrap();
            lib.save_pdf(id, &[7; 5000]).unwrap();
        }
        let all = inspect(&lib);
        assert_eq!(all.papers.len(), 2, "a glossary is not a paper of its own");
        assert!(all.papers.iter().all(|p| p.doc_bytes > 5000), "the PDF counts");
        assert_eq!((all.translations_count, all.other_bytes), (0, 0));
        clear_translations(&lib, None);
        assert_eq!(lib.glossary("arxiv-1", Lang::Ko).len(), 1);

        let left = clear_all_papers(&lib, true).summary;
        assert_eq!(left.papers.iter().map(|p| (&p.id[..], p.unsynced_annotations)).collect::<Vec<_>>(), [("arxiv-1", 1)]);
        assert!(lib.root().join("arxiv-1.notes.json").exists() && lib.glossary("arxiv-1", Lang::Ko).len() == 1);
        let names: Vec<_> = std::fs::read_dir(lib.root()).unwrap().flatten().map(|f| f.file_name().to_string_lossy().into_owned()).collect();
        assert!(names.iter().all(|n| n.starts_with("arxiv-1.")), "{names:?}");

        // Questions and Ideas are not storage to be cleared, sent or not.
        for (name, text) in [("research.notes.json", r#"[{"id":"q","markdown":"mine","dateModified":"2027-01-01","syncState":"synced"}]"#), ("research.zotero.json", "{}")] {
            std::fs::write(lib.root().join(name), text).unwrap();
        }
        assert!(inspect(&lib).papers.iter().all(|p| p.id != "research"));
        clear_all_papers(&lib, true);
        for name in ["research.notes.json", "research.zotero.json"] {
            let file = lib.root().join(name);
            assert!(file.exists(), "{name}");
            std::fs::remove_file(file).unwrap();
        }

        // Removed by hand: a note Zotero never got stays for when the paper is opened again, but is no paper.
        lib.remove("arxiv-1").unwrap();
        lib.set_summary("arxiv-1", Lang::Ko, "too late").unwrap();
        let names: Vec<_> = std::fs::read_dir(lib.root()).unwrap().flatten().map(|f| f.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["arxiv-1.notes.json"]);
        assert!(inspect(&lib).papers.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pictures_go_back_to_the_figure_with_their_caption() {
        let doc = |figs: &[(&str, &[&str])]| Doc {
            id: "p".into(),
            title: String::new(),
            source: "arXiv:2203.04955".into(),
            blocks: figs
                .iter()
                .enumerate()
                .map(|(i, (caption, images))| Block::Figure {
                    images: images.iter().map(|s| format!("data:{s}")).collect(),
                    caption: (!caption.is_empty()).then(|| Unit { id: i as u32, sentences: vec![caption.to_string()] }),
                })
                .collect(),
            math: vec![],
            anchors: Default::default(),
            reader: 0,
            pictures: false,
        };
        let images = |d: &Doc| d.blocks.iter().map(|b| if let Block::Figure { images, .. } = b { images.join(" ") } else { String::new() }).collect::<Vec<_>>();
        let alg = "**Algorithm 1** Training of ⟦M4⟧";
        // The last figure shows the first one's picture again, as the authors meant it.
        let mut page = doc(&[("Figure 1: Overview.", &["a"]), (alg, &[]), ("Figure 2: Results.", &["b", "c"]), ("", &["d"]), ("Figure 3: Again.", &["a"])]);
        page.pictures = true;
        let right = images(&page);

        // An algorithm box has no picture and takes none from the figure after it.
        let mut opened = page.clone();
        assert_eq!(super::splice_images(&mut opened, &page), 0);
        let mut cleared = doc(&[("Figure 1: Overview.", &[]), ("**Algorithm 1** Training of ⟦M9⟧", &[]), ("Figure 2: Results.", &[]), ("", &[]), ("Figure 3: Again.", &[])]);
        assert_eq!(super::splice_images(&mut cleared, &page), 4);
        assert_eq!(images(&cleared), right);
        // Shifted by an older version, one caption reworded since.
        let mut shifted = doc(&[("Figure 1: Overview.", &["a"]), (alg, &["b", "c"]), ("Figure 2: Our results.", &["d"]), ("", &["a"]), ("Figure 3: Again.", &["a"])]);
        super::splice_images(&mut shifted, &page);
        assert_eq!(images(&shifted), right);
        // Pictures cut from the PDF fill empty places only.
        let cut = doc(&[("Figure 1: Overview.", &["cut1"]), ("Figure 2: Results.", &["cut2"])]);
        let mut half = doc(&[("Figure 1: Overview.", &["a"]), ("Figure 2: Results.", &[])]);
        assert_eq!(super::splice_images(&mut half, &cut), 1);
        assert_eq!(images(&half), ["data:a", "data:cut2"]);
        // A figure the page no longer has keeps its picture.
        let mut other = doc(&[("Figure 9: Gone.", &["z"])]);
        assert_eq!(super::splice_images(&mut other, &page), 0);
    }

    #[test]
    fn translations_follow_their_formulas_when_the_numbers_change() {
        let dir = std::env::temp_dir().join(format!("op-math-{}-{:?}", std::process::id(), std::thread::current().id()));
        let lib = Library::open(dir.clone()).unwrap();
        let doc = |units: &[(u32, &[&str])], math: &[&str]| Doc {
            id: "pdf-math".into(),
            title: "T".into(),
            source: "zotero/T".into(),
            blocks: units
                .iter()
                .map(|(id, s)| Block::Para { unit: Unit { id: *id, sentences: s.iter().map(|x| x.to_string()).collect() } })
                .collect(),
            math: math.iter().map(|m| m.to_string()).collect(),
            anchors: Default::default(),
            reader: 2,
            pictures: false,
        };
        let old = doc(
            &[(0, &["We ⟦M0⟧, a model."]), (1, &["Both ⟦M1⟧ and ⟦M2⟧ work.", "Yes."]), (2, &["Now ⟦M3⟧ too."])],
            &["\\mathrm{introduce}_{1}", "x_{t}", "𝜋_{0}", "y"],
        );
        lib.save(&old).unwrap();
        let ko = |id: u32, s: &[&str]| Unit { id, sentences: s.iter().map(|x| x.to_string()).collect() };
        lib.add_translations(&old.id, Mode::Plain, Lang::Ko, &[ko(0, &["우리는 ⟦M0⟧."]), ko(1, &["⟦M2⟧와 ⟦M1⟧ 모두 된다.", "네."]), ko(2, &["이제 ⟦M3⟧도."])])
            .unwrap();
        let mut new = doc(
            &[(0, &["We introduce ⟦M0⟧ over ⟦M1⟧, a model."]), (1, &["Both ⟦M2⟧ and ⟦M3⟧ work.", "Yes."]), (2, &["Now ⟦M4⟧ too."])],
            &["π_{1}", "z", "x_{t}", "π_{0}", "w"],
        );
        new.reader = 3;
        super::replace_text(&lib, &old.id, &old, new).unwrap();
        let tr = lib.translations(&old.id, Mode::Plain, Lang::Ko);
        assert_eq!(tr.get(&1).unwrap(), &["⟦M3⟧와 ⟦M2⟧ 모두 된다.", "네."]);
        // The sentence and the formula that are different now are translated again.
        assert!(!tr.contains_key(&0) && !tr.contains_key(&2));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn sentences_are_found_again_in_a_new_reading_of_the_paper() {
        let doc = |units: &[(u32, &[&str])]| Doc {
            id: "p".into(),
            title: String::new(),
            source: String::new(),
            blocks: units
                .iter()
                .map(|(id, s)| Block::Para {
                    unit: crate::model::Unit { id: *id, sentences: s.iter().map(|x| x.to_string()).collect() },
                })
                .collect(),
            math: vec![],
            anchors: Default::default(),
            reader: 0,
            pictures: false,
        };
        let old = doc(&[
            (0, &["We train on data."]),
            (1, &["It works.", "The encoder is ini-", "tialized with weights from ImageNet."]),
            (2, &["It works.", "This one is gone entirely now."]),
        ]);
        let new = doc(&[
            (0, &["A Title"]),
            (1, &["We train on data.", "It works."]),
            (2, &["The encoder is initialized with weights from ImageNet.", "It works."]),
        ]);
        let m = moved_sentences(&old, &new);
        assert_eq!(m.get(&(0, 0)), Some(&(1, 0)));
        assert_eq!(m.get(&(1, 0)), Some(&(1, 1)));
        assert_eq!(m.get(&(1, 2)), Some(&(2, 0)));
        assert_eq!(m.get(&(2, 0)), Some(&(2, 1)));
        assert_eq!(m.get(&(2, 1)), None);
    }

}
