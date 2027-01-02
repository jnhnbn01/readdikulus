import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/**
 * Horizontal overflow container for the bottom reader dock.
 * Keeps every dock control at its natural width (never clips/shrinks buttons),
 * shows subtle edge fades when scrollable, and smoothly auto-scrolls when the
 * pointer hovers near the left or right edge (mirroring EdgeToc).
 */
export function DockScroll({ children, className = '' }: { children: ReactNode; className?: string }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const velRef = useRef(0)
  const rafRef = useRef(0)
  const [fade, setFade] = useState<{ left: boolean; right: boolean }>({ left: false, right: false })

  const updateFade = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const overflow = el.scrollWidth > el.clientWidth + 2
    const left = overflow && el.scrollLeft > 2
    const right = overflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 2
    setFade(prev => (prev.left === left && prev.right === right ? prev : { left, right }))
  }, [])

  // An observer tells at once, and when the frame has been laid out. Measured right after a render, a long paper beside it would be
  // laid out once more only for this; the same holds for the other small parts that fit themselves.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => updateFade())
    ro.observe(el)
    // What is in it can grow by itself, and other buttons can come.
    for (const child of el.children) ro.observe(child)
    return () => ro.disconnect()
  })

  const stopAutoScroll = useCallback(() => {
    velRef.current = 0
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
  }, [])

  useEffect(() => () => stopAutoScroll(), [stopAutoScroll])

  const pump = useCallback(() => {
    const el = scrollRef.current
    const vel = velRef.current
    if (!el || Math.abs(vel) < 0.1) {
      rafRef.current = 0
      return
    }
    el.scrollLeft += vel
    updateFade()
    rafRef.current = requestAnimationFrame(pump)
  }, [updateFade])

  const onMouseMove = useCallback(
    (e: MouseEvent) => {
      const el = scrollRef.current
      if (!el) return
      const overflow = el.scrollWidth > el.clientWidth + 2
      if (!overflow) {
        stopAutoScroll()
        return
      }
      const rect = el.getBoundingClientRect()
      const edgePx = Math.min(44, rect.width * 0.18)
      const relLeft = e.clientX - rect.left
      const relRight = rect.right - e.clientX
      if (relLeft < edgePx) {
        velRef.current = -((edgePx - relLeft) / edgePx) * 5.2
      } else if (relRight < edgePx) {
        velRef.current = ((edgePx - relRight) / edgePx) * 5.2
      } else {
        velRef.current = 0
      }
      if (Math.abs(velRef.current) >= 0.1 && !rafRef.current) {
        rafRef.current = requestAnimationFrame(pump)
      }
    },
    [pump, stopAutoScroll]
  )
  // Listened to on the element itself: buttons put in from elsewhere in the app (portals) don't tell React's parent.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.addEventListener('mousemove', onMouseMove)
    el.addEventListener('mouseleave', stopAutoScroll)
    return () => {
      el.removeEventListener('mousemove', onMouseMove)
      el.removeEventListener('mouseleave', stopAutoScroll)
    }
  }, [onMouseMove, stopAutoScroll])

  return (
    <div
      ref={scrollRef}
      className={`reader-dock-scroll${fade.left ? ' fade-left' : ''}${fade.right ? ' fade-right' : ''}${className ? ` ${className}` : ''}`}
      onScroll={updateFade}
    >
      {children}
    </div>
  )
}
