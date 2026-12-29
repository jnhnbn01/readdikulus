/** The pause that ends one move of the fingers. */
const PAUSE = 120
/** How far to pull at the side of a page before it turns. */
const FAR = 220
/** Slower than this, a move is only fading out: the page is let go. */
const SLOW = 6
/** One notch of a mouse wheel turned sideways. */
const NOTCH = 100

/**
 * Turns pages by scrolling sideways, against a spring: a page is pulled along until it has been pulled far enough,
 * and springs back when it is let go before that. A trackpad goes on sending after the fingers have left it, less and
 * less each time: what is left of the move that turned a page must not turn the next one. A move that began within a
 * page wider than the window stops at its side; only the next push turns it.
 * `pull`: how far, from -1 to 1; 0 lets go.
 */
export function pageWheel({ turn, atEdge, pull }: { turn: (by: 1 | -1) => boolean; atEdge: (by: 1 | -1) => boolean; pull: (part: number) => void }) {
  let last = -Infinity
  let before = 0
  let turned = 0
  let locked = false
  let began = false
  let sum = 0
  const letGo = () => {
    if (sum) pull(0)
    sum = 0
  }
  /** True when the page is not to scroll by this. */
  return (delta: number, now: number): boolean => {
    const size = Math.abs(delta)
    const fresh = now - last > PAUSE
    // What is left of a move only fades: when it grows, the fingers push again.
    const pushed = size > before && size > SLOW
    last = now
    before = size
    if (locked) {
      if (!fresh && !(pushed && now - turned > 300)) return true
      locked = false
      began = true
    }
    if (!size) return false
    const by = delta > 0 ? 1 : -1
    if (!atEdge(by)) {
      began = false
      letGo()
      return false
    }
    if (fresh) {
      began = true
      letGo()
    }
    if (size < SLOW && !fresh) {
      letGo()
      return true
    }
    sum = Math.sign(sum) === -by ? delta : sum + delta
    const enough = Math.abs(sum) >= FAR || (fresh && size >= NOTCH)
    if (began && enough && turn(by)) {
      sum = 0
      turned = now
      locked = true
      return true
    }
    // Begun further in, or no page there: it gives a little, and no more.
    pull(by * Math.min(Math.abs(sum) / FAR, began ? 1 : 0.4))
    return true
  }
}
