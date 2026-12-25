// The size of a text box on a PDF page. Its words are the annotation's comment, as in Zotero, whose reader draws
// them in the box as it was saved: whatever changes the words or the letters has to fit the box to them.

import type { Annotation, AnnotationPosition, UpdateAnnotationInput } from './api'

type Rect = [number, number, number, number]

/** Zotero's size for a new box, and the sizes it offers. */
export const TEXT_SIZE = 14
const SIZES = [6, 8, 10, 12, 14, 18, 24, 36, 48, 64, 72, 96, 144, 192]
/** How wide a box grows while it is written in before its lines break. */
export const MAX_WIDTH = 300
/** Left at the end of the line, as Zotero does: its letters may come out a little wider. */
const ROOM = 5

/** How much room the words take, in points: on lines of `width`, or on as few lines as they were written in. */
function measure(text: string, size: number, width?: number): { w: number; h: number } {
  const el = document.createElement('div')
  el.className = 'rd-text rd-text-measure'
  el.style.fontSize = `${size}px`
  if (width !== undefined) el.style.width = `${width}px`
  // A last empty line counts too.
  el.textContent = (text || 'A') + '\u200b'
  document.body.append(el)
  const r = el.getBoundingClientRect()
  el.remove()
  return { w: r.width, h: r.height }
}

const round = (n: number) => Math.round(n * 100) / 100
export const roundRect = (r: Rect): Rect => r.map(round) as Rect

/**
 * Gives a box another width and height, however it is turned. It grows to the right and down, so its first letter
 * stays where it is, or with -1 to the left (`right`) and up (`down`).
 */
export function resized(p: AnnotationPosition, w: number, h: number, right: 1 | -1 = 1, down: 1 | -1 = 1): AnnotationPosition {
  const r = p.rects![0]!
  const a = ((p.rotation ?? 0) * Math.PI) / 180
  const dw = (right * (w - (r[2] - r[0]))) / 2
  const dh = (down * (h - (r[3] - r[1]))) / 2
  const cx = (r[0] + r[2]) / 2 + dw * Math.cos(a) + dh * Math.sin(a)
  const cy = (r[1] + r[3]) / 2 + dw * Math.sin(a) - dh * Math.cos(a)
  return { ...p, rects: [roundRect([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2])] }
}

/** Fits a box to its words. A box of one line is as wide as they are; one of several keeps its width. */
export function fitText(p: AnnotationPosition, text: string, how: { fixed?: boolean; max?: number } = {}): AnnotationPosition {
  const r = p.rects?.[0]
  if (!r) return p
  const size = p.fontSize ?? TEXT_SIZE
  const fixed = how.fixed ?? r[3] - r[1] >= 2 * size
  const natural = fixed ? 0 : measure(text, size).w + ROOM
  const w = fixed ? r[2] - r[0] : Math.max(size, Math.min(natural, how.max ?? MAX_WIDTH))
  return resized(p, w, measure(text, size, w).h)
}

/**
 * A box pulled by one of its grips, `x` and `y` points along its own lines and down them. A side makes it wider or
 * narrower and the lines break anew; a corner makes the letters larger or smaller. The other side or corner stays.
 */
export function pulled(p: AnnotationPosition, text: string, grip: string, x: number, y: number): AnnotationPosition {
  const r = p.rects![0]!
  const size = p.fontSize ?? TEXT_SIZE
  const w = r[2] - r[0]
  const h = r[3] - r[1]
  const right = grip.includes('w') ? -1 : 1
  const down = grip.includes('n') ? -1 : 1
  if (grip.length === 1) {
    const wide = Math.max(size, w + right * x)
    return resized(p, wide, measure(text, size, wide).h, right)
  }
  // How far along the diagonal.
  const by = 1 + (right * x * w + down * y * h) / (w * w + h * h)
  const fontSize = Math.min(200, Math.max(5, Math.round(size * by * 2) / 2))
  const natural = measure(text, size).w + ROOM
  // Lines broken by the box's width break at the same words, larger or smaller.
  const fixed = h >= 2 * size || w > natural + 1
  const wide = fixed ? (w * fontSize) / size : measure(text, fontSize).w + ROOM
  return { ...resized(p, wide, measure(text, fontSize, wide).h, right, down), fontSize }
}

export function textSizeAfter(size: number, dir: 1 | -1): number {
  return (dir > 0 ? SIZES.find(s => s > size) : SIZES.filter(s => s < size).pop()) ?? size
}

/** An edit of a text box's words made away from the page, with the box fitted to them. */
export function withTextFit(before: Annotation | undefined, patch: UpdateAnnotationInput): UpdateAnnotationInput {
  if (before?.annotationType !== 'text' || !before.position?.rects?.length || patch.comment === undefined || patch.position) return patch
  return { ...patch, position: fitText(before.position, patch.comment) }
}
