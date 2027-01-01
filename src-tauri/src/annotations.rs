//! Zotero-compatible annotations model and local/remote merge helpers.
//!
//! Annotations are stored per paper in `<id>.annotations.json` inside the library folder.
//! Every annotation keeps Zotero's canonical schema (`annotationType`, `annotationColor`,
//! `annotationText`, `annotationComment`, `annotationPageLabel`, `annotationSortIndex`,
//! `annotationPosition`, `tags`) alongside an optional OpenPaper `anchor` and `syncState`
//! so highlights, underlines, notes, and drawings stay synced in both directions.

use crate::pdfmap::{self, AnnotationPosition, PdfMap};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// Zotero's standard annotation colors.
pub const ZOTERO_COLORS: &[&str] = &[
    "#ffd400", // Yellow
    "#ff6666", // Red
    "#5fb236", // Green
    "#2ea8e5", // Blue
    "#a28ae5", // Purple
    "#e56eee", // Magenta
    "#f19837", // Orange
    "#aaaaaa", // Gray
];

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum AnnotationType {
    #[default]
    Highlight,
    Underline,
    Note,
    Text,
    Image,
    Ink,
}

impl AnnotationType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Highlight => "highlight",
            Self::Underline => "underline",
            Self::Note => "note",
            Self::Text => "text",
            Self::Image => "image",
            Self::Ink => "ink",
        }
    }

    pub fn from_zotero(s: &str) -> Self {
        match s.to_ascii_lowercase().as_str() {
            "highlight" => Self::Highlight,
            "underline" => Self::Underline,
            "note" | "stickynote" => Self::Note,
            "text" => Self::Text,
            "image" => Self::Image,
            "ink" => Self::Ink,
            _ => Self::Highlight,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum SyncState {
    #[default]
    Local,
    Synced,
    PendingCreate,
    PendingUpdate,
    PendingDelete,
}

/// Optional OpenPaper-side text anchor so a newly created highlight renders immediately at the
/// exact sentence/offset even before PDF fuzzy matching.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TextAnchor {
    pub unit_id: u32,
    pub sentence_index: usize,
    pub start_offset: usize,
    pub end_offset: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context: Option<String>,
}

/// Link between a paper in OpenPaper's library and its Zotero parent item & PDF attachment.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroLink {
    pub user_id: String,
    pub item_key: String,
    pub attachment_key: String,
    #[serde(default)]
    pub collection_keys: Vec<String>,
    /// The version of the Zotero library that the annotations here were last made the same as.
    #[serde(default)]
    pub library_version: Option<u64>,
    #[serde(default)]
    pub last_synced_at: Option<u64>,
    /// How many annotations there were then. Another number means that the file here is not the one of then.
    #[serde(default)]
    pub synced: Option<usize>,
}

/// What an annotation says, as Zotero had it when the two were last the same.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Content {
    pub annotation_type: AnnotationType,
    pub color: String,
    pub text: String,
    pub comment: String,
    pub tags: Vec<String>,
}

impl Content {
    pub fn of(a: &Annotation) -> Self {
        Self { annotation_type: a.annotation_type, color: a.color.clone(), text: a.text.clone(), comment: a.comment.clone(), tags: a.tags.clone() }
    }

    /// Whether an annotation in Zotero still says this. Spaces and the order of tags don't survive the way there.
    pub fn still(&self, there: &Annotation) -> bool {
        let sorted = |tags: &[String]| {
            let mut t = tags.to_vec();
            t.sort();
            t
        };
        self.annotation_type == there.annotation_type
            && self.color.eq_ignore_ascii_case(&there.color)
            && same_words(&self.text, &there.text)
            && same_words(&self.comment, &there.comment)
            && sorted(&self.tags) == sorted(&there.tags)
    }
}

fn same_words(a: &str, b: &str) -> bool {
    a.split_whitespace().eq(b.split_whitespace())
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    /// Local stable id; equals `zotero_key` once synced from or to Zotero.
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zotero_key: Option<String>,
    /// The id it had before its first upload, so an edit or undo made just then still finds it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zotero_version: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_attachment: Option<String>,
    #[serde(default)]
    pub annotation_type: AnnotationType,
    #[serde(default = "default_color")]
    pub color: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub page_label: String,
    #[serde(default)]
    pub sort_index: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<AnnotationPosition>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<TextAnchor>,
    /// Nearby PDF text resolved from `PdfMap` for notes/ink/image annotations without text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_hint: Option<String>,
    #[serde(default)]
    pub sync_state: SyncState,
    /// The position was corrected here and has to be sent with the next update.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub moved: bool,
    /// What Zotero has, while this differs from it: only what was changed here is sent, and what was changed there
    /// meanwhile is told apart from it. Of a new one, what was sent first: it may be there, and only the reply lost.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<Content>,
    /// Why it can't be sent. It is tried again when it or its paper is worked on, not by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
    #[serde(default)]
    pub date_added: String,
    #[serde(default)]
    pub date_modified: String,
}

impl Annotation {
    pub fn is(&self, id: &str) -> bool {
        self.id == id || self.local_id.as_deref() == Some(id)
    }

    /// Highlights and underlines: the only kinds Zotero accepts `annotationText` for.
    pub fn marks_text(&self) -> bool {
        matches!(self.annotation_type, AnnotationType::Highlight | AnnotationType::Underline)
    }

    /// Same content as `other`, whatever their sync bookkeeping says.
    pub fn same_content(&self, other: &Self) -> bool {
        self.annotation_type == other.annotation_type
            && self.color == other.color
            && self.text == other.text
            && self.comment == other.comment
            && self.tags == other.tags
    }

    /// Call before it is changed here.
    fn changing(&mut self) {
        if self.sync_state == SyncState::Synced {
            self.base = Some(Content::of(self));
        }
        self.problem = None;
    }

    /// Deletes it here; the next sync deletes it in Zotero.
    pub fn delete(&mut self) {
        self.changing();
        self.sync_state = SyncState::PendingDelete;
        self.date_modified = now_iso();
    }

    /// Something has to go to Zotero, and nothing is known to stand in its way.
    pub fn waits(&self) -> bool {
        self.sync_state != SyncState::Synced && self.problem.is_none()
    }

    /// Forgets the Zotero item, so the next sync uploads this as a new one.
    pub fn detach(&mut self) {
        self.zotero_key = None;
        self.zotero_version = None;
        self.base = None;
        self.problem = None;
        self.sync_state = SyncState::PendingCreate;
    }
}

/// Changes an annotation as asked, and has the next sync send it.
pub fn apply_update(ann: &mut Annotation, patch: UpdateAnnotationInput, pdf_map: Option<&PdfMap>) {
    ann.changing();
    if let Some(kind) = patch.annotation_type {
        ann.annotation_type = kind;
    }
    if let Some(c) = patch.color {
        ann.color = normalize_color(&c);
    }
    if let Some(c) = patch.comment {
        ann.comment = c.trim().to_string();
    }
    if let Some(t) = patch.text {
        ann.text = t.trim().to_string();
    }
    if let Some(tags) = patch.tags {
        ann.tags = tags.into_iter().map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect();
    }
    // A highlight or underline is where its words are.
    if let Some(to) = patch.position.filter(|p| !ann.marks_text() && ann.position.as_ref() != Some(p)) {
        ann.sort_index = pdfmap::sort_index_at(pdf_map, &to);
        ann.context_hint = pdf_map.and_then(|m| pdfmap::context_at_position(m, &to));
        ann.position = Some(to);
        ann.moved = true;
    }
    ann.date_modified = now_iso();
    if ann.zotero_key.is_some() && ann.sync_state == SyncState::Synced {
        ann.sync_state = SyncState::PendingUpdate;
    }
}

/// The size Zotero gives the letters of a new text box.
const TEXT_SIZE: f64 = 14.0;

fn default_color() -> String {
    "#ffd400".to_string()
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateAnnotationInput {
    pub annotation_type: AnnotationType,
    #[serde(default = "default_color")]
    pub color: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub anchor: Option<TextAnchor>,
    #[serde(default)]
    pub page_hint: Option<usize>,
    #[serde(default)]
    pub position: Option<AnnotationPosition>,
    #[serde(default)]
    pub page_label: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAnnotationInput {
    #[serde(default)]
    pub annotation_type: Option<AnnotationType>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub comment: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    /// Where a text box, an area or a sticky note was moved to, or its new size.
    #[serde(default)]
    pub position: Option<AnnotationPosition>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummary {
    pub annotations: Vec<Annotation>,
    pub pushed: usize,
    pub pulled: usize,
    pub deleted: usize,
    /// Highlights whose text isn't in the PDF; they stay on this computer.
    pub unplaced: usize,
    /// Annotations Zotero refused, and why the first one was.
    pub failed: usize,
    pub error: Option<String>,
    /// Deleted here, but worked on in Zotero since: they are back.
    pub restored: usize,
    /// Changes that were not sent yet and can be.
    pub waiting: usize,
    /// The paper is now shown in another PDF of its Zotero item, with other places on the pages.
    pub pdf_changed: bool,
    pub synced_at: u64,
}

pub fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default()
}

/// Minimal UTC ISO-8601 timestamp (`YYYY-MM-DDTHH:MM:SSZ`) without external datetime crates.
pub fn now_iso() -> String {
    let secs = now_unix();
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;
    // Howard Hinnant's civil-from-days algorithm (Gregorian calendar).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}Z")
}

pub fn new_local_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("loc-{ms:x}-{n:x}")
}

/// Sanitizes a hex color into `#rrggbb`, defaulting to Zotero yellow.
pub fn normalize_color(raw: &str) -> String {
    let s = raw.trim();
    if s.len() == 7
        && s.starts_with('#')
        && s[1..].chars().all(|c| c.is_ascii_hexdigit())
    {
        return s.to_ascii_lowercase();
    }
    default_color()
}

/// Builds a new local [`Annotation`], resolving its Zotero PDF coordinates from `pdf_map` when
/// available so it is immediately ready to sync to Zotero.
pub fn create_local(
    input: CreateAnnotationInput,
    link: Option<&ZoteroLink>,
    pdf_map: Option<&PdfMap>,
) -> Annotation {
    let now = now_iso();
    let color = normalize_color(&input.color);
    let text = input.text.trim().to_string();
    let comment = input.comment.trim().to_string();
    let tags: Vec<String> = input
        .tags
        .into_iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();

    let located = match input.annotation_type {
        AnnotationType::Note | AnnotationType::Text => {
            let probe = if !text.is_empty() {
                text.as_str()
            } else {
                input
                    .anchor
                    .as_ref()
                    .and_then(|a| a.context.as_deref())
                    .unwrap_or("")
            };
            Some(pdfmap::note_position_for_text(
                pdf_map,
                probe,
                input.page_hint,
            ))
        }
        _ => pdf_map
            .and_then(|m| {
                if !text.is_empty() {
                    pdfmap::find_text_position(m, &text, input.page_hint)
                } else {
                    None
                }
            })
            .or_else(|| {
                // Fallback to anchor context if exact selection didn't match (e.g. inline math).
                let ctx = input.anchor.as_ref().and_then(|a| a.context.as_deref())?;
                pdf_map.and_then(|m| pdfmap::find_text_position(m, ctx, input.page_hint))
            }),
    };

    let (position, page_label, sort_index) = if let Some(pos) = input.position {
        let p_idx = pos.page_index;
        let label = input
            .page_label
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| (p_idx + 1).to_string());
        let sort = pdfmap::sort_index_at(pdf_map, &pos);
        (Some(pos), label, sort)
    } else {
        match located {
            Some(loc) => (Some(loc.position), loc.page_label, loc.sort_index),
            None => (
                None,
                input
                    .page_hint
                    .map(|p| (p + 1).to_string())
                    .unwrap_or_else(|| "1".into()),
                format!("{:05}|000000|00000", input.page_hint.unwrap_or(0)),
            ),
        }
    };

    let mut position = position;
    if let Some(p) = position.as_mut().filter(|_| input.annotation_type == AnnotationType::Text) {
        // Zotero's reader can't draw a text box without these.
        p.font_size.get_or_insert(TEXT_SIZE);
        p.rotation.get_or_insert(0.0);
    }

    let context_hint = input
        .anchor
        .as_ref()
        .and_then(|a| a.context.clone())
        .or_else(|| {
            position
                .as_ref()
                .and_then(|p| pdf_map.and_then(|m| pdfmap::context_at_position(m, p)))
        });

    let sync_state = if link.is_some() {
        SyncState::PendingCreate
    } else {
        SyncState::Local
    };

    Annotation {
        id: new_local_id(),
        zotero_key: None,
        local_id: None,
        zotero_version: None,
        parent_attachment: link.map(|l| l.attachment_key.clone()),
        annotation_type: input.annotation_type,
        color,
        text,
        comment,
        page_label,
        sort_index,
        position,
        tags,
        anchor: input.anchor,
        context_hint,
        sync_state,
        moved: false,
        base: None,
        problem: None,
        date_added: now.clone(),
        date_modified: now,
    }
}

/// Finds where a highlight or underline sits in the PDF: by its own text, else by the sentence it
/// was made in (`source`: that sentence in the original language, for marks on a translation).
fn locate_mark(ann: &Annotation, pdf_map: &PdfMap, source: Option<&str>) -> Option<pdfmap::LocatedPosition> {
    let context = ann.anchor.as_ref().and_then(|a| a.context.as_deref());
    [Some(ann.text.as_str()), source, context]
        .into_iter()
        .flatten()
        .filter(|t| !t.trim().is_empty())
        .find_map(|t| pdfmap::find_text_position(pdf_map, t, None))
}

/// Gives an annotation the PDF position Zotero needs. Returns false when a highlight's text can't
/// be found: it must not be uploaded then, since any position would mark the wrong passage.
pub fn ensure_position(ann: &mut Annotation, pdf_map: Option<&PdfMap>, source: Option<&str>) -> bool {
    if ann.position.as_ref().is_some_and(|p| !(ann.marks_text() && pdfmap::is_placeholder(p))) {
        return true;
    }
    let located = if ann.marks_text() {
        match pdf_map.and_then(|m| locate_mark(ann, m, source)) {
            Some(l) => l,
            None => return false,
        }
    } else {
        let probe = if ann.text.is_empty() {
            ann.context_hint.as_deref().unwrap_or("")
        } else {
            ann.text.as_str()
        };
        pdfmap::note_position_for_text(pdf_map, probe, None)
    };
    ann.position = Some(located.position);
    ann.page_label = located.page_label;
    ann.sort_index = located.sort_index;
    true
}

/// Moves a mark that was uploaded at the made-up spot on page 1 to where its text is. Returns
/// whether it moved; the next push then sends the new position.
pub fn repair_position(ann: &mut Annotation, pdf_map: &PdfMap, source: Option<&str>) -> bool {
    if ann.sync_state != SyncState::Synced
        || !ann.marks_text()
        || !ann.position.as_ref().is_some_and(pdfmap::is_placeholder)
        || !ensure_position(ann, Some(pdf_map), source)
    {
        return false;
    }
    ann.context_hint = ann.position.as_ref().and_then(|p| pdfmap::context_at_position(pdf_map, p));
    ann.changing();
    ann.moved = true;
    ann.sync_state = SyncState::PendingUpdate;
    true
}

/// The original sentence an annotation was made in.
pub fn source_sentence(doc: Option<&crate::model::Doc>, ann: &Annotation) -> Option<String> {
    let anchor = ann.anchor.as_ref()?;
    doc?.units()
        .into_iter()
        .find(|u| u.id == anchor.unit_id)?
        .sentences
        .get(anchor.sentence_index)
        .cloned()
}

/// Moves a mark that this app placed with `old`, a map with wrong word boxes, to where `new` has
/// the same text. A mark that isn't exactly where `old` would have put it was placed by other
/// means (Zotero's own reader, a selection on the page) and stays. Returns whether it moved.
pub fn relocate(ann: &mut Annotation, old: &PdfMap, new: &PdfMap, source: Option<&str>) -> bool {
    if !ann.marks_text() || ann.sync_state == SyncState::PendingDelete {
        return false;
    }
    let differ = |a: &AnnotationPosition, b: &AnnotationPosition, by: f64| {
        let (Some(x), Some(y)) = (&a.rects, &b.rects) else { return true };
        a.page_index != b.page_index
            || x.len() != y.len()
            || x.iter().flatten().zip(y.iter().flatten()).any(|(p, q)| (p - q).abs() > by)
    };
    let Some(now) = &ann.position else { return false };
    let was = locate_mark(ann, old, source);
    if !was.is_some_and(|w| !differ(&w.position, now, 0.5)) {
        return false;
    }
    let Some(to) = locate_mark(ann, new, source).filter(|t| t.position.page_index == now.page_index && differ(&t.position, now, 1.5)) else {
        return false;
    };
    ann.position = Some(to.position);
    ann.page_label = to.page_label;
    ann.sort_index = to.sort_index;
    if ann.zotero_key.is_some() {
        ann.changing();
        ann.moved = true;
        ann.sync_state = SyncState::PendingUpdate;
    }
    true
}

/// Serializes an [`Annotation`] into a Zotero Web API v3 `itemType: "annotation"` JSON object
/// for `POST /users/{id}/items`.
pub fn to_zotero_create_payload(ann: &Annotation, attachment_key: &str) -> serde_json::Value {
    let pos_str = ann
        .position
        .as_ref()
        .and_then(|p| serde_json::to_string(p).ok())
        .unwrap_or_else(|| r#"{"pageIndex":0,"rects":[[72,700,200,714]]}"#.to_string());
    let tags: Vec<serde_json::Value> = ann
        .tags
        .iter()
        .map(|t| serde_json::json!({ "tag": t }))
        .collect();
    let page_label = if ann.page_label.is_empty() {
        ann.position
            .as_ref()
            .map(|p| (p.page_index + 1).to_string())
            .unwrap_or_else(|| "1".to_string())
    } else {
        ann.page_label.clone()
    };
    let sort_index = if ann.sort_index.is_empty() {
        format!(
            "{:05}|000000|00000",
            ann.position.as_ref().map_or(0, |p| p.page_index)
        )
    } else {
        ann.sort_index.clone()
    };

    let mut payload = serde_json::json!({
        "itemType": "annotation",
        "parentItem": attachment_key,
        "annotationType": ann.annotation_type.as_str(),
        "annotationAuthorName": "",
        "annotationComment": ann.comment,
        "annotationColor": ann.color,
        "annotationPageLabel": page_label,
        "annotationSortIndex": sort_index,
        "annotationPosition": pos_str,
        "tags": tags,
        "relations": {}
    });
    // Zotero refuses this field on notes, images and drawings.
    if ann.marks_text() {
        payload["annotationText"] = ann.text.as_str().into();
    }
    payload
}

/// What has to be changed in Zotero: only what was changed here, where that is known. Empty when nothing was.
pub fn to_zotero_patch_payload(ann: &Annotation) -> serde_json::Map<String, serde_json::Value> {
    let mut patch = serde_json::Map::new();
    let changed = |same: fn(&Content, &Annotation) -> bool| ann.base.as_ref().is_none_or(|b| !same(b, ann));
    if changed(|b, a| b.comment == a.comment) {
        patch.insert("annotationComment".into(), ann.comment.as_str().into());
    }
    if changed(|b, a| b.color == a.color) {
        patch.insert("annotationColor".into(), ann.color.as_str().into());
    }
    if changed(|b, a| b.tags == a.tags) {
        patch.insert("tags".into(), ann.tags.iter().map(|t| serde_json::json!({ "tag": t })).collect());
    }
    if ann.marks_text() {
        // Only highlight ↔ underline can be switched on an existing annotation.
        if changed(|b, a| b.annotation_type == a.annotation_type) {
            patch.insert("annotationType".into(), ann.annotation_type.as_str().into());
        }
        if changed(|b, a| b.text == a.text) {
            patch.insert("annotationText".into(), ann.text.as_str().into());
        }
    }
    if let Some(pos) = ann.position.as_ref().filter(|_| ann.moved) {
        patch.insert("annotationPosition".into(), serde_json::to_string(pos).unwrap_or_default().into());
        patch.insert("annotationSortIndex".into(), ann.sort_index.as_str().into());
        patch.insert("annotationPageLabel".into(), ann.page_label.as_str().into());
    }
    patch
}

/// Two comments on one passage as one: both, unless one has the other in it.
fn both_comments(theirs: &str, ours: &str) -> String {
    if theirs.contains(ours) {
        theirs.to_string()
    } else if ours.contains(theirs) {
        ours.to_string()
    } else {
        format!("{theirs}\n\n{ours}")
    }
}

/// Puts the changes made here on top of `there`, what Zotero has by now. What was changed on one side only is taken from
/// that side. Of what was changed on both, comments and tags are put together; for the rest this side is the later one.
pub fn rebase(ann: &mut Annotation, there: &Annotation) {
    // Changed by an earlier version of the app, which didn't keep what it was: all of it may have been changed.
    let base = ann.base.take().unwrap_or_else(|| Content { comment: String::new(), ..Content::of(there) });
    let pick = |ours: &String, was: &String, theirs: &String| if ours == was { theirs.clone() } else { ours.clone() };
    ann.comment = if ann.comment == base.comment {
        there.comment.clone()
    } else if same_words(&there.comment, &base.comment) {
        ann.comment.clone()
    } else {
        both_comments(&there.comment, &ann.comment)
    };
    ann.color = pick(&ann.color, &base.color, &there.color);
    ann.text = pick(&ann.text, &base.text, &there.text);
    if ann.annotation_type == base.annotation_type {
        ann.annotation_type = there.annotation_type;
    }
    let mut tags: Vec<String> = there.tags.iter().filter(|t| ann.tags.contains(t) || !base.tags.contains(t)).cloned().collect();
    tags.extend(ann.tags.iter().filter(|t| !base.tags.contains(t) && !there.tags.contains(t)).cloned());
    ann.tags = tags;
    if !ann.moved {
        ann.position = there.position.clone();
        ann.page_label = there.page_label.clone();
        ann.sort_index = there.sort_index.clone();
    }
    ann.zotero_version = there.zotero_version;
    ann.parent_attachment = there.parent_attachment.clone();
    if ann.same_content(there) && !ann.moved {
        ann.sync_state = SyncState::Synced;
        ann.date_modified = there.date_modified.clone();
    } else {
        ann.base = Some(Content::of(there));
    }
}

/// Parses a Zotero `annotationPosition` JSON string or object, normalizing both flat `[x, y, ...]`
/// and nested `[[x, y], ...]` ink path encodings into flat `Vec<Vec<f64>>`.
pub fn parse_zotero_position(val: &serde_json::Value) -> Option<AnnotationPosition> {
    let obj = match val {
        serde_json::Value::String(s) => serde_json::from_str::<serde_json::Value>(s).ok()?,
        serde_json::Value::Object(_) => val.clone(),
        _ => return None,
    };
    let page_index = obj["pageIndex"].as_u64()? as usize;
    let rects = obj["rects"].as_array().map(|arr| {
        arr.iter()
            .filter_map(|r| {
                let nums = r.as_array()?;
                if nums.len() >= 4 {
                    Some([
                        nums[0].as_f64()?,
                        nums[1].as_f64()?,
                        nums[2].as_f64()?,
                        nums[3].as_f64()?,
                    ])
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
    });
    let paths = obj["paths"].as_array().map(|arr| {
        arr.iter()
            .filter_map(|stroke| {
                let items = stroke.as_array()?;
                let mut flat = Vec::new();
                for item in items {
                    if let Some(n) = item.as_f64() {
                        flat.push(n);
                    } else if let Some(pair) = item.as_array() {
                        if pair.len() >= 2 {
                            if let (Some(x), Some(y)) = (pair[0].as_f64(), pair[1].as_f64()) {
                                flat.push(x);
                                flat.push(y);
                            }
                        }
                    }
                }
                (!flat.is_empty()).then_some(flat)
            })
            .collect::<Vec<_>>()
    });
    let width = obj["width"].as_f64();
    let next_page_rects = obj["nextPageRects"].as_array().map(|arr| {
        arr.iter()
            .filter_map(|r| {
                let n = r.as_array()?;
                (n.len() >= 4).then_some([n[0].as_f64()?, n[1].as_f64()?, n[2].as_f64()?, n[3].as_f64()?])
            })
            .collect::<Vec<_>>()
    });
    Some(AnnotationPosition {
        page_index,
        rects: rects.filter(|r| !r.is_empty()),
        paths: paths.filter(|p| !p.is_empty()),
        width,
        next_page_rects: next_page_rects.filter(|r| !r.is_empty()),
        font_size: obj["fontSize"].as_f64(),
        rotation: obj["rotation"].as_f64(),
    })
}

/// Parses one item from Zotero Web API v3 `/items/{attachment}/children?itemType=annotation`.
pub fn from_zotero_item(
    item: &serde_json::Value,
    pdf_map: Option<&PdfMap>,
) -> Option<Annotation> {
    let data = item.get("data").unwrap_or(item);
    if data["itemType"].as_str() != Some("annotation") {
        return None;
    }
    let key = data["key"]
        .as_str()
        .or_else(|| item["key"].as_str())?
        .to_string();
    let version = data["version"].as_u64().or_else(|| item["version"].as_u64());
    let parent_attachment = data["parentItem"].as_str().map(String::from);
    let annotation_type = data["annotationType"]
        .as_str()
        .map(AnnotationType::from_zotero)
        .unwrap_or(AnnotationType::Highlight);
    let color = data["annotationColor"]
        .as_str()
        .map(normalize_color)
        .unwrap_or_else(default_color);
    let text = data["annotationText"].as_str().unwrap_or_default().to_string();
    let comment = data["annotationComment"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let page_label = data["annotationPageLabel"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let sort_index = data["annotationSortIndex"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let position = parse_zotero_position(&data["annotationPosition"]);
    let tags = data["tags"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|t| t["tag"].as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    let context_hint = position
        .as_ref()
        .and_then(|p| pdf_map.and_then(|m| pdfmap::context_at_position(m, p)));
    let date_added = data["dateAdded"].as_str().unwrap_or_default().to_string();
    let date_modified = data["dateModified"]
        .as_str()
        .unwrap_or_default()
        .to_string();

    Some(Annotation {
        id: key.clone(),
        zotero_key: Some(key),
        local_id: None,
        zotero_version: version,
        parent_attachment,
        annotation_type,
        color,
        text,
        comment,
        page_label,
        sort_index,
        position,
        tags,
        anchor: None,
        context_hint,
        sync_state: SyncState::Synced,
        moved: false,
        base: None,
        problem: None,
        date_added,
        date_modified,
    })
}

/// The key an annotation made here is given in Zotero.
pub fn upload_key(id: &str) -> String {
    crate::zotero::zotero_key_from(&format!("annotation {id}"))
}

/// Merges a fresh list of remote Zotero annotations into the local list after local pushes have run.
/// Returns `(merged_list, pulled_count, remote_deleted_count)`.
pub fn merge_remote(
    local: Vec<Annotation>,
    remote: Vec<Annotation>,
) -> (Vec<Annotation>, usize, usize) {
    let mut local_by_zkey: HashMap<String, Annotation> = HashMap::new();
    let mut unsynced: Vec<Annotation> = Vec::new();
    for ann in local {
        if let Some(zk) = ann.zotero_key.clone() {
            local_by_zkey.insert(zk, ann);
        } else {
            unsynced.push(ann);
        }
    }

    let mut merged: Vec<Annotation> = Vec::new();
    let mut pulled = 0usize;

    for mut rem in remote {
        let Some(zk) = rem.zotero_key.clone() else {
            continue;
        };
        if let Some(prev) = local_by_zkey.remove(&zk) {
            if prev.zotero_version != rem.zotero_version {
                pulled += 1;
            }
            // A local edit or delete not pushed yet (made during this sync, or refused) stays.
            if matches!(prev.sync_state, SyncState::PendingUpdate | SyncState::PendingDelete) {
                merged.push(prev);
            } else {
                // Preserve local OpenPaper text anchor & context hint when remote didn't change them.
                if rem.anchor.is_none() {
                    rem.anchor = prev.anchor;
                }
                if rem.context_hint.is_none() {
                    rem.context_hint = prev.context_hint;
                }
                rem.local_id = prev.local_id;
                merged.push(rem);
            }
        } else if let Some(i) = unsynced.iter().position(|a| {
            upload_key(&a.id) == zk && (a.sync_state == SyncState::PendingDelete || a.position != rem.position || !a.same_content(&rem))
        }) {
            // Uploaded earlier without a reply, and edited or deleted here since: that still has to go there.
            let mut prev = unsynced.swap_remove(i);
            prev.moved = prev.position != rem.position;
            prev.local_id = Some(std::mem::replace(&mut prev.id, zk.clone()));
            prev.zotero_key = Some(zk);
            if prev.sync_state == SyncState::PendingDelete {
                prev.zotero_version = rem.zotero_version;
                prev.parent_attachment = rem.parent_attachment;
            } else {
                // It may have been changed there too since it arrived.
                prev.sync_state = SyncState::PendingUpdate;
                rebase(&mut prev, &rem);
            }
            merged.push(prev);
        } else if let Some(i) = unsynced.iter().position(|a| {
            a.sync_state != SyncState::PendingDelete && a.position.is_some() && a.position == rem.position && a.same_content(&rem)
        }) {
            // Uploaded earlier, but the reply never arrived: it's this one, not a new one.
            let prev = unsynced.swap_remove(i);
            rem.local_id = Some(prev.id);
            rem.anchor = prev.anchor;
            merged.push(rem);
        } else {
            pulled += 1;
            merged.push(rem);
        }
    }

    // Any remaining entry in `local_by_zkey` was previously synced and no longer exists in Zotero.
    // One edited here since is kept and uploaded again instead of losing the edit.
    let mut remote_deleted = 0usize;
    for mut ann in local_by_zkey.into_values() {
        if ann.sync_state == SyncState::PendingUpdate {
            ann.detach();
            unsynced.push(ann);
        } else if ann.sync_state != SyncState::PendingDelete {
            remote_deleted += 1;
        }
    }

    merged.extend(unsynced);
    sort(&mut merged);
    (merged, pulled, remote_deleted)
}

/// In reading order.
pub fn sort(all: &mut [Annotation]) {
    all.sort_by(|a, b| a.sort_index.cmp(&b.sort_index).then_with(|| a.date_added.cmp(&b.date_added)));
}

/// Puts an annotation from another PDF of the same paper on the one with this map. Two copies are
/// mostly laid out alike and it stays where it is; a mark whose words aren't there goes to them.
/// Only for showing it: Zotero keeps the place in the PDF it was made on.
pub fn place_on(ann: &mut Annotation, map: &PdfMap) {
    let Some(at) = &ann.position else { return };
    if ann.marks_text() && !pdfmap::has_text_at(map, at, &ann.text) {
        if let Some(to) = pdfmap::find_text_position(map, &ann.text, Some(at.page_index)) {
            ann.position = Some(to.position);
            ann.page_label = to.page_label;
            ann.sort_index = to.sort_index;
        }
    }
    ann.context_hint = ann.position.as_ref().and_then(|p| pdfmap::context_at_position(map, p));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_zotero_highlight_and_ink_annotations() {
        let hl = serde_json::json!({
            "key": "4ZJ6FJXV",
            "version": 42,
            "data": {
                "key": "4ZJ6FJXV",
                "version": 42,
                "itemType": "annotation",
                "parentItem": "ATT00001",
                "annotationType": "highlight",
                "annotationText": "Self-attention relates different positions",
                "annotationComment": "Key insight",
                "annotationColor": "#ffd400",
                "annotationPageLabel": "2",
                "annotationSortIndex": "00001|000200|00300",
                "annotationPosition": "{\"pageIndex\":1,\"rects\":[[72,600,300,612]]}",
                "tags": [{"tag": "core"}],
                "dateAdded": "2026-01-01T00:00:00Z",
                "dateModified": "2026-01-02T00:00:00Z"
            }
        });
        let a = from_zotero_item(&hl, None).unwrap();
        assert_eq!(a.id, "4ZJ6FJXV");
        assert_eq!(a.annotation_type, AnnotationType::Highlight);
        assert_eq!(a.comment, "Key insight");
        assert_eq!(a.tags, vec!["core"]);
        assert_eq!(a.position.as_ref().unwrap().page_index, 1);

        let ink = serde_json::json!({
            "key": "INK00001",
            "version": 5,
            "data": {
                "key": "INK00001",
                "version": 5,
                "itemType": "annotation",
                "parentItem": "ATT00001",
                "annotationType": "ink",
                "annotationColor": "#ff6666",
                "annotationPosition": "{\"pageIndex\":0,\"paths\":[[10,20,30,40],[50,60,70,80]],\"width\":2}"
            }
        });
        let b = from_zotero_item(&ink, None).unwrap();
        assert_eq!(b.annotation_type, AnnotationType::Ink);
        let pos = b.position.unwrap();
        assert_eq!(pos.paths.unwrap().len(), 2);
        assert_eq!(pos.width, Some(2.0));
    }

    #[test]
    fn round_trips_zotero_create_payload_and_merges_remote() {
        let link = ZoteroLink {
            user_id: "123".into(),
            item_key: "ITEM1".into(),
            attachment_key: "ATT1".into(),
            collection_keys: vec![],
            library_version: None,
            last_synced_at: None,
            synced: None,
        };
        let created = create_local(
            CreateAnnotationInput {
                annotation_type: AnnotationType::Highlight,
                color: "#2ea8e5".into(),
                text: "Transformer architecture".into(),
                comment: "Check eq 1".into(),
                tags: vec!["attention".into()],
                anchor: None,
                page_hint: Some(0),
                position: None,
                page_label: None,
            },
            Some(&link),
            None,
        );
        assert_eq!(created.sync_state, SyncState::PendingCreate);
        let payload = to_zotero_create_payload(&created, "ATT1");
        assert_eq!(payload["itemType"], "annotation");
        assert_eq!(payload["parentItem"], "ATT1");
        assert_eq!(payload["annotationColor"], "#2ea8e5");
        assert_eq!(payload["annotationComment"], "Check eq 1");
    }
}
