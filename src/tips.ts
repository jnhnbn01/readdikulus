/**
 * The names of icons and other `title` texts, drawn by the app. The web view of the desktop app does
 * not reliably show the browser's own, and most buttons are an icon whose name is only there.
 *
 * While the pointer is on an element its `title` is set aside, so the browser's never shows as well.
 */
const DELAY = 350
/** From one button to the next, the name follows at once. */
const WARM = 400
const GAP = 7
const EDGE = 8

export function showTitles() {
  const tip = document.createElement('div')
  tip.className = 'tip'
  tip.setAttribute('role', 'tooltip')
  tip.hidden = true
  document.body.append(tip)

  let on: HTMLElement | null = null
  let kept = ''
  let timer = 0
  let hiddenAt = -Infinity

  const place = (el: HTMLElement) => {
    const at = el.getBoundingClientRect()
    const w = tip.offsetWidth
    const h = tip.offsetHeight
    const below = at.bottom + GAP + h + EDGE <= window.innerHeight
    tip.style.left = `${Math.max(EDGE, Math.min(window.innerWidth - w - EDGE, at.left + at.width / 2 - w / 2))}px`
    tip.style.top = `${below ? at.bottom + GAP : Math.max(EDGE, at.top - GAP - h)}px`
  }
  const show = () => {
    if (!on?.isConnected || !kept) return
    tip.textContent = kept
    tip.hidden = false
    place(on)
  }
  const hide = () => {
    window.clearTimeout(timer)
    if (!tip.hidden) hiddenAt = performance.now()
    tip.hidden = true
  }
  const leave = () => {
    hide()
    // Unless the app gave it another one meanwhile.
    if (on && !on.hasAttribute('title')) on.setAttribute('title', kept)
    on = null
    kept = ''
  }

  document.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch') return
    const el = e.target instanceof Element ? e.target.closest<HTMLElement>('[title]') : null
    // Inside the same element still: its title is set aside, so only an outer one can be found.
    if (on && e.target instanceof Node && on.contains(e.target) && (!el || el.contains(on))) return
    leave()
    const text = el?.getAttribute('title')?.trim()
    if (!el || !text) return
    on = el
    kept = text
    el.removeAttribute('title')
    if (performance.now() - hiddenAt < WARM) show()
    else timer = window.setTimeout(show, DELAY)
  })
  document.documentElement.addEventListener('pointerleave', leave)
  window.addEventListener('blur', leave)
  // Pressing, typing and scrolling put the name away until the pointer comes back.
  for (const type of ['pointerdown', 'keydown', 'wheel'] as const) document.addEventListener(type, hide, { capture: true, passive: true })
}
