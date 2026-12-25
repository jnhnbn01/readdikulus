import { getCurrentWindow } from '@tauri-apps/api/window'

/** The see-through frame: wherever it has nothing to press, it moves the window. */
const FRAME = '.bar, .activity-rail, .side, .status-bar, .reader-dock'
/** What is pressed, typed in, selected or dragged by itself there, and menus and dialogs opened from it. */
const USED = [
  'button, a, input, select, textarea, label, summary, form, [draggable="true"], [contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"]), [role="button"], [role="menu"], [role="menuitem"], [role="dialog"], [role="separator"], [role="slider"]',
  '.tab, .zotero-col-row, .ann-card, .note-card, .modal-back, .sb-pop, .ctx-menu, .reader-dock.is-ask, [data-tauri-drag-region="false"]',
].join(', ')
/** As wide as a scroll bar: pressing one scrolls. */
const SCROLLBAR = 14

function onScrollbar(from: Element, frame: Element, x: number): boolean {
  for (let el: Element | null = from; el; el = el === frame ? null : el.parentElement) {
    if (el.scrollHeight <= el.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue
    if (x > el.getBoundingClientRect().right - SCROLLBAR) return true
  }
  return false
}

/** Whether pressing here moves the window. */
export function movesWindow(target: EventTarget | null, x: number): boolean {
  if (!(target instanceof Element)) return false
  // The gaps around the sheet are the frame itself.
  if (target.classList.contains('app')) return true
  const frame = target.closest(FRAME)
  return !!frame && !target.closest(USED) && !onScrollbar(target, frame, x)
}

/** The top bar's own drag region (`data-tauri-drag-region`) is Tauri's, with double-click to zoom; this is the rest. */
export function dragWindowByFrame() {
  if (!('__TAURI_INTERNALS__' in window)) return
  window.addEventListener('mousedown', e => {
    if (e.button !== 0 || e.ctrlKey || e.defaultPrevented || !movesWindow(e.target, e.clientX)) return
    // No text gets selected on the way, but a field being typed in is left, as by any click beside it.
    e.preventDefault()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    void getCurrentWindow().startDragging().catch(() => {})
  })
}
