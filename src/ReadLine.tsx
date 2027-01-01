import { useLayoutEffect, useRef } from 'react'

let at = 0
let line: HTMLElement | null = null
const paint = () => line && (line.style.transform = `scaleX(${at.toFixed(4)})`)

/** How far the paper on screen is scrolled, 0 to 1. Written straight to the line: it changes with every frame of a scroll. */
export function setReadAt(ratio: number) {
  at = ratio
  paint()
}

/** How far one has read, along the foot of the dock. Side by side, each paper has a line of its own over it instead. */
export function ReadLine() {
  const own = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    line = own.current
    paint()
    return () => void (line = null)
  }, [])
  return (
    <span className="read-line" aria-hidden="true">
      <span ref={own} />
    </span>
  )
}
