import { isMac } from './platform'

/** Set by the backend in a window torn off from a tab: that window shows just this paper. */
export const DETACHED = (window as unknown as { __READDIKULUS_DETACHED__?: { docId: string; title: string } }).__READDIKULUS_DETACHED__ ?? null

/** Set in the window of a single note. */
export const NOTE_WINDOW = (window as unknown as { __READDIKULUS_NOTE__?: { docId: string; noteId: string | null; title: string } }).__READDIKULUS_NOTE__ ?? null

/** Set in the window of a piece held in sight. `from`: where it is in the paper, as `jumpTo` takes it. */
export type Piece = {
  docId: string
  /** "Figure 3", or the page it was cut from. */
  label: string
  /** Its pictures, or it as it stands in the text view. */
  pictures: string[]
  html?: string
  /** Cut from the PDF's pages, so in the dark theme it is as dark as they are. */
  paper?: boolean
  from: string | null
}
export const PIECE_WINDOW = (window as unknown as { __READDIKULUS_PIECE__?: Piece }).__READDIKULUS_PIECE__ ?? null

export const inTauri = '__TAURI_INTERNALS__' in window

// On macOS the app menu owns ⌘T and ⌘W (src-tauri/src/main.rs) and sends them as a `menu` event.
export const nativeMenu = isMac && inTauri
