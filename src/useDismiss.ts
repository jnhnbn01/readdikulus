import { useEffect, useRef } from 'react'

type Box = React.RefObject<HTMLElement | null>

/** Closes what is open when one presses outside all of its boxes, or Escape. `alone`: nothing behind it hears that Escape. */
export function useDismiss(open: boolean, boxes: Box | Box[], close: () => void, alone = false) {
  const now = useRef({ boxes, close })
  now.current = { boxes, close }
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => {
      if (![now.current.boxes].flat().some(b => b.current?.contains(e.target as Node))) now.current.close()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (alone) e.stopPropagation()
      now.current.close()
    }
    document.addEventListener('pointerdown', down)
    document.addEventListener('keydown', key, alone)
    return () => {
      document.removeEventListener('pointerdown', down)
      document.removeEventListener('keydown', key, alone)
    }
  }, [open, alone])
}
