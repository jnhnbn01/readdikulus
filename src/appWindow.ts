import { isMac } from './platform'

/** Set by the backend in a window torn off from a tab: that window shows just this paper. */
export const DETACHED = (window as unknown as { __READDIKULUS_DETACHED__?: { docId: string; title: string } }).__READDIKULUS_DETACHED__ ?? null

export const inTauri = '__TAURI_INTERNALS__' in window

// On macOS the app menu owns ⌘T and ⌘W (src-tauri/src/main.rs) and sends them as a `menu` event.
export const nativeMenu = isMac && inTauri
