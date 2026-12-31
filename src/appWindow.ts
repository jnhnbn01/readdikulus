import { isMac } from './platform'

/** Set by the backend in a window torn off from a tab: that window shows just this paper. */
export const DETACHED = (window as unknown as { __READDIKULUS_DETACHED__?: { docId: string; title: string } }).__READDIKULUS_DETACHED__ ?? null

/** Set in the window of a single note. */
export const NOTE_WINDOW = (window as unknown as { __READDIKULUS_NOTE__?: { docId: string; noteId: string | null; title: string } }).__READDIKULUS_NOTE__ ?? null

/** A part of a PDF page, as `[left, bottom, right, top]` in points. */
export type Spot = { pageIndex: number; rect: [number, number, number, number] }

/**
 * A piece of a paper held in sight: which figure, table or equation it is, or which part of a page. It is
 * remembered with the paper as this, and drawn from the paper each time.
 */
export type Piece = {
  docId: string
  /** "Figure 3", or the page it is a part of. */
  label: string
  /** The figure, table or equation; without one, the piece is the part of the page itself, live. */
  block?: number
  /** Where it is in the PDF; without it, it is shown as in the text view. */
  spot?: Spot
  /** A cited paper instead: its number in the bibliography, if it has one there, and the entry as it is printed. */
  ref?: { num: number | null; text: string }
}
/** Set in the window of a piece. `again`: it was open before, so its size is the reader's. */
export const PIECE_WINDOW = (window as unknown as { __READDIKULUS_PIECE__?: { piece: Piece; onTop: boolean; again: boolean } }).__READDIKULUS_PIECE__ ?? null

export const inTauri = '__TAURI_INTERNALS__' in window

// On macOS the app menu owns ⌘T and ⌘W (src-tauri/src/main.rs) and sends them as a `menu` event.
export const nativeMenu = isMac && inTauri
