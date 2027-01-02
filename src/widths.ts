/**
 * The window widths at which something is laid out in another way, as classes on the document: `.upto-1080` up to 1080 px. As media queries,
 * each width crossed would have every element's style worked out anew, and one drag of the window's edge crosses most of them.
 */
const WIDTHS = [720, 820, 860, 900, 960, 1000, 1020, 1039, 1060, 1080]

export function followWidth() {
  const on = document.documentElement.classList
  const tell = () => {
    for (const w of WIDTHS) if (on.contains(`upto-${w}`) !== innerWidth <= w) on.toggle(`upto-${w}`, innerWidth <= w)
  }
  tell()
  window.addEventListener('resize', tell)
}
