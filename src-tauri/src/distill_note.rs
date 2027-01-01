//! What the reader distills of a paper is one of its notes as well: it stands in their list, holds pictures like them, and goes to
//! Zotero with them. The Distill keeps its own file, with the comments and hints that are no part of a note, and these two
//! functions keep the words of both the same.

use crate::distill::Distill;
use crate::library::Library;
use crate::zotero::{load_local_notes, place_of, same_text, save_paper_note, without_pictures};
use std::sync::Mutex;

/// The first line of the note, by which it is known in Zotero and on another Mac.
const HEAD: &str = "# Distill";

fn as_note(text: &str) -> String {
    format!("{HEAD}\n\n{}", text.trim())
}
fn is_distill(note: &str) -> bool {
    note.trim_start().lines().next().is_some_and(|l| l.trim() == HEAD)
}
fn text_of(note: &str) -> String {
    let note = note.trim();
    if is_distill(note) { note.lines().skip(1).collect::<Vec<_>>().join("\n").trim().to_string() } else { note.to_string() }
}
/// A picture has another name once Zotero has it.
fn same(a: &str, b: &str) -> bool {
    same_text(&without_pictures(a), &without_pictures(b))
}

static ONE: Mutex<()> = Mutex::new(());

/// Saves what was distilled, and its note. Returns it as it is now: the note may have been changed in Zotero meanwhile.
pub fn save(library: &Library, id: &str, distill: Distill) -> Result<Distill, String> {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    // Which note it is, is known here alone.
    let Distill { note, note_text, .. } = library.distill(id);
    library.set_distill(id, &Distill { note, note_text, ..distill })?;
    bring_together(library, id)
}

/// The Distill of a paper, after it and its note were brought together.
pub fn together(library: &Library, id: &str) -> Result<Distill, String> {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    bring_together(library, id)
}

fn bring_together(library: &Library, id: &str) -> Result<Distill, String> {
    let mut d = library.distill(id);
    let notes = load_local_notes(library, id);
    let mine = (!d.note.is_empty()).then(|| place_of(&notes, &d.note)).flatten();
    // One that came from Zotero, where this Mac does not know yet whose it is.
    let found = mine.or_else(|| notes.iter().position(|n| is_distill(&n.markdown) && (!d.is_written() || same(&text_of(&n.markdown), &d.text))));
    let was = d.clone();
    match found.map(|i| &notes[i]) {
        Some(n) => {
            let known = mine.is_some();
            let changed_there = !known || !same(&n.markdown, &d.note_text);
            let changed_here = known && !same(&d.text, &text_of(&d.note_text));
            if changed_there && !changed_here {
                d.text = text_of(&n.markdown);
                d.updated_at = now();
            } else if changed_here && d.is_written() {
                // Changed on both sides, the other version is kept beside it, as with any note.
                let saved = save_paper_note(library, id, Some(&n.id), &as_note(&d.text), Some(&d.note_text))?;
                (d.note, d.note_text) = (saved.id, saved.markdown);
            }
            if !changed_here {
                (d.note, d.note_text) = (n.id.clone(), n.markdown.clone());
            }
        }
        // Deleted among the notes, it comes back only with new words.
        None if d.is_written() && (d.note.is_empty() || !same(&d.text, &text_of(&d.note_text))) => {
            let saved = save_paper_note(library, id, None, &as_note(&d.text), None)?;
            (d.note, d.note_text) = (saved.id, saved.markdown);
        }
        None => {}
    }
    if d != was {
        library.set_distill(id, &d)?;
    }
    Ok(d)
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |t| t.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::zotero::delete_paper_note;

    fn library(name: &str) -> Library {
        let dir = std::env::temp_dir().join(format!("readdikulus-distill-note-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        Library::open(dir).unwrap()
    }
    const P: &str = "paper-1";
    fn wrote(l: &Library, text: &str) -> Distill {
        save(l, P, Distill { text: text.into(), updated_at: now(), ..l.distill(P) }).unwrap()
    }
    fn notes(l: &Library) -> Vec<String> {
        load_local_notes(l, P).into_iter().map(|n| n.markdown).collect()
    }

    #[test]
    fn what_is_distilled_is_one_note() {
        let l = library("one");
        wrote(&l, "One setting for every task.");
        wrote(&l, "One setting for every task. $x^2$\n\n![Figure 1](note-image:0123456789abcdef0123456789abcdef)");
        assert_eq!(notes(&l), ["# Distill\n\nOne setting for every task. $x^2$\n\n![Figure 1](note-image:0123456789abcdef0123456789abcdef)"]);
        // Emptied, the note is left as it was, like any other.
        wrote(&l, "");
        assert_eq!(notes(&l).len(), 1);
    }

    #[test]
    fn one_written_before_becomes_a_note_and_keeps_the_rest() {
        let l = library("before");
        l.set_distill(P, &Distill { title: "T".into(), text: "Old words.".into(), compared: "Old words.".into(), hints: 2, updated_at: 5, ..Default::default() }).unwrap();
        let d = together(&l, P).unwrap();
        assert_eq!((d.text.as_str(), d.compared.as_str(), d.hints, d.updated_at), ("Old words.", "Old words.", 2, 5));
        together(&l, P).unwrap();
        assert_eq!(notes(&l), ["# Distill\n\nOld words."]);
    }

    #[test]
    fn a_note_changed_elsewhere_changes_it() {
        let l = library("elsewhere");
        let d = wrote(&l, "Mine.");
        save_paper_note(&l, P, Some(&d.note), "# Distill\n\nMine, from Zotero.", None).unwrap();
        assert_eq!(together(&l, P).unwrap().text, "Mine, from Zotero.");
        assert_eq!(notes(&l).len(), 1);
    }

    #[test]
    fn changed_on_both_sides_both_are_kept() {
        let l = library("both");
        let d = wrote(&l, "Mine.");
        save_paper_note(&l, P, Some(&d.note), "# Distill\n\nTheirs.", None).unwrap();
        let d = wrote(&l, "Mine, longer.");
        assert_eq!(d.text, "Mine, longer.");
        let mut all = notes(&l);
        all.sort();
        assert_eq!(all, ["# Distill\n\nMine, longer.", "# Distill\n\nTheirs."]);
        // And it stays at that.
        assert_eq!(together(&l, P).unwrap().text, "Mine, longer.");
        assert_eq!(notes(&l).len(), 2);
    }

    #[test]
    fn a_deleted_note_comes_back_only_with_new_words() {
        let l = library("deleted");
        let d = wrote(&l, "Mine.");
        delete_paper_note(&l, P, &d.note).unwrap();
        assert_eq!(together(&l, P).unwrap().text, "Mine.");
        assert!(notes(&l).is_empty());
        wrote(&l, "Mine again.");
        assert_eq!(notes(&l), ["# Distill\n\nMine again."]);
    }

    #[test]
    fn one_from_another_mac_is_taken_up() {
        let l = library("mac");
        save_paper_note(&l, P, None, "Something else.", None).unwrap();
        assert_eq!(together(&l, P).unwrap(), Distill::default());
        save_paper_note(&l, P, None, "# Distill\n\nWritten there.", None).unwrap();
        assert_eq!(together(&l, P).unwrap().text, "Written there.");
        wrote(&l, "Written there. And here.");
        assert_eq!(notes(&l).len(), 2);
    }
}
