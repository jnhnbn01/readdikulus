// The highlighting and underlining tools of the text view. With one in hand, words dragged over are marked at once
// instead of being asked about. The PDF view has its own (`pdfBoxes`).

import { useEffect, useRef, useState } from 'react'
import type { CreateAnnotationInput } from './api'
import { passageOf } from './Assistant'
import { lastColor, penTags, type MarkTool } from './markColors'

export const PENS: MarkTool[] = ['highlight', 'underline']
const NOT_TEXT = 'input, textarea, select, button, [contenteditable]:not([contenteditable="false"])'
const STILL = 4

/** `where`: what is on screen; the tool is put away when that changes, or when it is null. */
export function useTextPen(where: string | null, onMark: (input: CreateAnnotationInput, right: boolean) => void) {
  const [tool, setTool] = useState<MarkTool | null>(null)
  const mark = useRef(onMark)
  mark.current = onMark
  useEffect(() => setTool(null), [where])

  useEffect(() => {
    if (!tool || !where) return
    const root = document.documentElement
    root.dataset.pen = tool
    window.getSelection()?.removeAllRanges()
    let up: ((e: MouseEvent) => void) | null = null
    const drop = () => {
      if (up) window.removeEventListener('mouseup', up, true)
      up = null
    }
    const onDown = (e: MouseEvent) => {
      drop()
      const from = e.target
      if (e.button !== 0 || e.ctrlKey || !(from instanceof Element) || !from.closest('.reader') || from.closest(NOT_TEXT)) return
      const color = lastColor(tool)
      root.style.setProperty('--mark', color)
      up = m => {
        drop()
        const selection = window.getSelection()
        const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : null
        if (!selection || !range) return
        const quote = selection.toString().trim()
        selection.removeAllRanges()
        if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < STILL) return
        // What the drag ended on was not clicked.
        const click = (c: MouseEvent) => {
          c.preventDefault()
          c.stopPropagation()
        }
        window.addEventListener('click', click, true)
        window.setTimeout(() => window.removeEventListener('click', click, true))
        const inside = range.commonAncestorContainer
        const el = inside instanceof Element ? inside : inside.parentElement
        if (quote.length < 2 || quote.length > 2000 || !el?.closest('.reader')) return
        mark.current({ ...passageOf(range, quote), annotationType: tool, color, comment: '', tags: penTags(tool) }, !!el.closest('.split-right-col'))
      }
      window.addEventListener('mouseup', up, true)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('.ann-pop')) return
      const on = document.activeElement as HTMLElement | null
      if (on?.tagName === 'INPUT' || on?.tagName === 'TEXTAREA' || on?.isContentEditable) return
      e.preventDefault()
      setTool(null)
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      drop()
      delete root.dataset.pen
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [tool, where])

  return { tool, setTool }
}
