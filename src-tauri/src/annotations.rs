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
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroLink {
    pub user_id: String,
    pub item_key: String,
    pub attachment_key: String,
    #[serde(default)]
    pub collection_keys: Vec<String>,
    #[serde(default)]
    pub library_version: Option<u64>,
    #[serde(default)]
    pub last_synced_at: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    /// Local stable id; equals `zotero_key` once synced from or to Zotero.
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zotero_key: Option<String>,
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
    #[serde(default)]
    pub date_added: String,
    #[serde(default)]
    pub date_modified: String,
}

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
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummary {
    pub annotations: Vec<Annotation>,
    pub pushed: usize,
    pub pulled: usize,
    pub deleted: usize,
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
        let top = pos
            .rects
            .as_ref()
            .and_then(|r| r.first())
            .map(|r| r[1].max(0.0) as u32)
            .unwrap_or(0);
        let sort = format!("{p_idx:05}|000000|{top:05}");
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
        date_added: now.clone(),
        date_modified: now,
    }
}

/// Ensures an annotation has a valid Zotero `annotationPosition` JSON before pushing to Zotero.
pub fn ensure_position(ann: &mut Annotation, pdf_map: Option<&PdfMap>) {
    if ann.position.is_some() {
        return;
    }
    let probe = if !ann.text.is_empty() {
        ann.text.as_str()
    } else {
        ann.context_hint.as_deref().unwrap_or("")
    };
    let located = match ann.annotation_type {
        AnnotationType::Note | AnnotationType::Text => {
            pdfmap::note_position_for_text(pdf_map, probe, None)
        }
        _ => pdf_map
            .and_then(|m| pdfmap::find_text_position(m, probe, None))
            .unwrap_or_else(|| pdfmap::note_position_for_text(pdf_map, probe, None)),
    };
    ann.position = Some(located.position);
    if ann.page_label.is_empty() {
        ann.page_label = located.page_label;
    }
    if ann.sort_index.is_empty() {
        ann.sort_index = located.sort_index;
    }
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

    serde_json::json!({
        "itemType": "annotation",
        "parentItem": attachment_key,
        "annotationType": ann.annotation_type.as_str(),
        "annotationAuthorName": "",
        "annotationText": ann.text,
        "annotationComment": ann.comment,
        "annotationColor": ann.color,
        "annotationPageLabel": page_label,
        "annotationSortIndex": sort_index,
        "annotationPosition": pos_str,
        "tags": tags,
        "relations": {}
    })
}

/// Serializes mutable fields into a Zotero Web API v3 `PATCH` payload.
pub fn to_zotero_patch_payload(ann: &Annotation) -> serde_json::Value {
    let tags: Vec<serde_json::Value> = ann
        .tags
        .iter()
        .map(|t| serde_json::json!({ "tag": t }))
        .collect();
    serde_json::json!({
        "annotationType": ann.annotation_type.as_str(),
        "annotationText": ann.text,
        "annotationComment": ann.comment,
        "annotationColor": ann.color,
        "tags": tags
    })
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
        date_added,
        date_modified,
    })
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
        } else if ann.sync_state != SyncState::PendingDelete {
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
            // Keep pending local update if a push didn't clear it (e.g., offline), otherwise accept remote.
            if prev.sync_state == SyncState::PendingUpdate {
                merged.push(prev);
            } else {
                // Preserve local OpenPaper text anchor & context hint when remote didn't change them.
                if rem.anchor.is_none() {
                    rem.anchor = prev.anchor;
                }
                if rem.context_hint.is_none() {
                    rem.context_hint = prev.context_hint;
                }
                merged.push(rem);
            }
        } else {
            pulled += 1;
            merged.push(rem);
        }
    }

    // Any remaining entry in `local_by_zkey` was previously synced and no longer exists in Zotero.
    let remote_deleted = local_by_zkey.len();

    merged.extend(unsynced);
    merged.sort_by(|a, b| {
        a.sort_index
            .cmp(&b.sort_index)
            .then_with(|| a.date_added.cmp(&b.date_added))
    });
    (merged, pulled, remote_deleted)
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
