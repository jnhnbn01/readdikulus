/** Those that use the sizes one drags, or hand them on: the same as in styles/type.css, which says why. */
const SIZED =
  '.bar, .activity-rail, .side, .side-resize, .main-col, .reader-dock-wrap, .peek, .bottom-panel, .main, .zotero-library-view, .zotero-batch-bar, .reader-shell, .reader-shell > *, .split-stage > *, .split-scroll-pane, .split-scroll-pane > *, .anchor-pane, .anchor-pane > *, .edge-toc, .edge-toc > *'

type Size = '--side-w' | '--right-panels-w' | '--bottom-h'

/** Gives one of the sizes to the app and to all who use it. */
export function setSize(app: HTMLElement, name: Size, px: number) {
  const value = `${px}px`
  if (app.style.getPropertyValue(name) !== value) app.style.setProperty(name, value)
  for (const el of app.querySelectorAll<HTMLElement>(SIZED)) if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value)
}
