import { useCallback, useEffect, useRef, useState } from 'react'

/** Resting on a button this long shows what belongs to it, so that passing over one on the way there changes nothing. */
const OPEN = 110
const CLOSE = 180

type Shown<K> = { kind: K; el: HTMLElement; x: number; y: number; below: boolean }

/**
 * A card over a dock's button, there while the pointer is on either of them. It is drawn into the body, since the
 * dock scrolls and would cut it off. `half`: half of its width, kept inside the window. `wait`: how
 * long the pointer rests before it opens.
 */
export function useBesidePop<K>(half: number, wait = OPEN) {
  const [shown, setShown] = useState<Shown<K> | null>(null)
  const timer = useRef(0)
  const after = useCallback((ms: number, next: () => void) => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(next, ms)
  }, [])
  const beside = useCallback(
    (kind: K, el: HTMLElement): Shown<K> => {
      const r = el.getBoundingClientRect()
      // In split view the tools are at the top, with no room above.
      const below = r.top < 100
      return { kind, el, x: Math.min(Math.max(r.left + r.width / 2, half), window.innerWidth - half), y: below ? r.bottom : r.top, below }
    },
    [half]
  )
  const hide = useCallback(() => {
    window.clearTimeout(timer.current)
    setShown(null)
  }, [])
  useEffect(() => {
    // A bar with too little room scrolls under the pointer.
    const follow = (e: Event) => setShown(s => (s && e.target instanceof Node && e.target.contains(s.el) ? beside(s.kind, s.el) : s))
    document.addEventListener('scroll', follow, true)
    window.addEventListener('blur', hide)
    window.addEventListener('resize', hide)
    return () => {
      window.clearTimeout(timer.current)
      document.removeEventListener('scroll', follow, true)
      window.removeEventListener('blur', hide)
      window.removeEventListener('resize', hide)
    }
  }, [hide, beside])
  return {
    shown,
    hide,
    /** At once, as for a click. */
    open: useCallback((kind: K, el: HTMLElement) => {
      window.clearTimeout(timer.current)
      setShown(beside(kind, el))
    }, [beside]),
    enter: useCallback((kind: K, el: HTMLElement) => after(wait, () => el.isConnected && setShown(beside(kind, el))), [after, beside, wait]),
    leave: useCallback(() => after(CLOSE, () => setShown(null)), [after]),
    stay: useCallback(() => window.clearTimeout(timer.current), []),
  }
}
